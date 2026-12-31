import { randomUUID } from 'node:crypto';
import {
  ApplicationError,
  dataScopeKey,
  type AccountScope,
  type DeviceGrantView,
  type JsonValue,
  type RequestContext,
} from '@hi-harness/contracts';
import type { PluginDeviceClient } from '@hi-harness/plugin-sdk';
import { WebSocket } from 'ws';
import type { GatewayDependencies, GatewayOptions } from './api.js';
import { sessionHash } from './http.js';

type Payload = Record<string, JsonValue>;
type Registration = {
  adapter: string;
  token: string;
  agentId: string;
  name: string;
  platform: string;
};
interface Endpoint {
  context: RequestContext;
  adapter: string;
  session: string;
  grantId?: string;
  owner?: { lifetime: AbortSignal; runId?: string };
  releasing?: Promise<void>;
  info: { id: string; platform: string; name: string };
  authorized(): Promise<boolean>;
  call(action: Payload, signal?: AbortSignal): Promise<Payload>;
  close(): void;
}

function unavailable(): never {
  throw new ApplicationError('unavailable', 'Device disconnected or outcome unknown');
}

function matches(context: RequestContext, adapter: string, endpoint: Endpoint) {
  return (
    endpoint.adapter === adapter &&
    context.principalId === context.scope.accountId &&
    context.delegationRef === undefined &&
    dataScopeKey(context.scope) === dataScopeKey(endpoint.context.scope)
  );
}

// Shared by both listeners of one Runtime. Never route by a device name or a caller-supplied grant.
export function createDeviceExecutors(
  listPaired?: (context: RequestContext) => Promise<readonly DeviceGrantView[]>,
) {
  const active = new Map<string, Endpoint>();
  return {
    register(endpoint: Endpoint) {
      for (const old of active.values()) {
        if (matches(endpoint.context, endpoint.adapter, old) && old.grantId === endpoint.grantId) {
          active.delete(old.info.id);
          old.close();
        }
      }
      active.set(endpoint.info.id, endpoint);
      return () => active.delete(endpoint.info.id);
    },
    logout(session: string) {
      for (const endpoint of active.values()) {
        if (endpoint.session === session) endpoint.close();
      }
    },
    revoke(owner: AccountScope, deviceId: string) {
      for (const device of active.values()) {
        const scope = device.context.scope;
        if (
          device.grantId === deviceId &&
          scope.tenantId === owner.tenantId &&
          scope.accountId === owner.accountId
        ) {
          active.delete(device.info.id);
          device.close();
        }
      }
    },
    client(context: RequestContext, adapter: string, lifetime: AbortSignal): PluginDeviceClient {
      lifetime.addEventListener(
        'abort',
        () => {
          for (const device of active.values()) {
            if (device.owner?.lifetime !== lifetime) continue;
            const { runId } = device.owner;
            delete device.owner;
            // Allow cancellations to propagate before releasing, and fence the next activation.
            device.releasing = Promise.resolve()
              .then(() => device.call({ type: 'release', ...(runId !== undefined && { runId }) }))
              .then((result) => {
                if (!result.ok) device.close();
              }, device.close)
              .finally(() => {
                delete device.releasing;
              });
          }
        },
        { once: true },
      );
      return {
        async list(options) {
          lifetime.throwIfAborted();
          if (
            context.principalId !== context.scope.accountId ||
            context.delegationRef !== undefined
          )
            return [];
          const devices = [...active.values()].filter((d) => matches(context, adapter, d));
          const [valid, paired] = await Promise.all([
            Promise.all(devices.map((device) => device.authorized())),
            options?.includePaired && listPaired ? listPaired(context) : [],
          ]);
          lifetime.throwIfAborted();
          const connected = devices.filter((d, i) => valid[i] && active.has(d.info.id));
          const registered = new Set(connected.map((d) => d.grantId));
          return [
            ...connected.map((d) => ({ ...d.info })),
            ...paired
              .filter(
                (d) =>
                  d.grantSource === 'pairing' &&
                  (d.platform === 'android' || d.platform === 'ios') &&
                  !registered.has(d.deviceId),
              )
              .map((d) => ({
                id: randomUUID(),
                name: d.alias || d.deviceModel || d.deviceName,
                platform: d.platform,
                connected: false as const,
                ...(d.online !== undefined && { online: d.online }),
              })),
          ];
        },
        async invoke(id, action, signal) {
          const device = active.get(id);
          if (!device || !matches(context, adapter, device)) return unavailable();
          if (device.releasing) await device.releasing;
          lifetime.throwIfAborted();
          const owner = device.owner ?? { lifetime };
          if (owner.lifetime !== lifetime) throw new ApplicationError('conflict', 'Device is busy');
          const abort = signal ? AbortSignal.any([lifetime, signal]) : lifetime;
          if (action.type === 'status') return device.call(action, abort);
          device.owner = owner;
          const runId = typeof action.runId === 'string' ? action.runId : undefined;
          // The device can bind the first run before its reply reaches the gateway.
          const claiming = action.type !== 'release' && !owner.runId && runId;
          if (claiming) owner.runId = claiming;
          let result;
          try {
            result = await device.call(action, abort);
          } catch (error) {
            // A lost reply can leave the device holding the run until teardown.
            if (claiming && !(error instanceof ApplicationError && error.code === 'unavailable'))
              delete owner.runId;
            throw error;
          }
          if (!result.ok || device.owner !== owner) return result;
          if (action.type === 'release') {
            if (!owner.runId || owner.runId === runId) delete device.owner;
          } else if (runId) owner.runId = runId;
          return result;
        },
      };
    },
  };
}

function registration(frame: Payload): frame is Payload & Registration {
  return (
    frame.type === 'auth' &&
    frame.version === 1 &&
    typeof frame.token === 'string' &&
    !!frame.token &&
    frame.token.length <= 8192 &&
    typeof frame.agentId === 'string' &&
    /^[A-Za-z0-9_.:-]{1,160}$/.test(frame.agentId) &&
    typeof frame.adapter === 'string' &&
    /^[a-z][a-z0-9-]{0,63}$/.test(frame.adapter) &&
    typeof frame.platform === 'string' &&
    ['macos', 'android', 'ios'].includes(frame.platform) &&
    typeof frame.name === 'string' &&
    frame.name.trim().length > 0 &&
    frame.name.length <= 128 &&
    !/\p{Cc}/u.test(frame.name)
  );
}

export function deviceListener(deps: GatewayDependencies, options: GatewayOptions) {
  const clients = new Set<WebSocket>();
  const direct = options.surface === 'direct_access';
  async function identity(frame: Registration) {
    if (!deps.authenticateExecutor) return unavailable();
    const { token, agentId, platform } = frame;
    const { context, device } = await deps.authenticateExecutor(token, agentId);
    if (direct) {
      if (
        device?.grantSource !== 'pairing' ||
        device.platform !== (platform === 'macos' ? 'desktop' : platform)
      )
        return unavailable();
    } else if (device || platform !== 'macos') return unavailable();
    if (context.scope.agentId !== agentId) return unavailable();
    if (context.delegationRef !== undefined || context.principalId !== context.scope.accountId)
      return unavailable();
    return { context, device };
  }
  return {
    connect(ws: WebSocket) {
      if (clients.size >= (options.maxSyncConnections ?? 100)) return ws.terminate();
      clients.add(ws);
      let unregister: (() => void) | undefined;
      let cancelled: string | undefined;
      let pending: { id: string; verifying?: boolean; finish(result?: Payload): void } | undefined;
      let checkingStatus: Promise<Payload> | undefined;
      let alive = true;
      const close = () => {
        unregister?.();
        pending?.finish();
        ws.terminate();
      };
      const reject = () => {
        unregister?.();
        pending?.finish();
        ws.close(1008);
      };
      const deadline = setTimeout(close, 5000);
      const heartbeat = setInterval(() => {
        if (!alive) return close();
        alive = false;
        ws.ping();
      }, options.heartbeatMs ?? 30000);
      ws.on('pong', () => {
        alive = true;
      });
      ws.once('error', close);
      ws.once('close', () => {
        clients.delete(ws);
        clearTimeout(deadline);
        clearInterval(heartbeat);
        unregister?.();
        pending?.finish();
      });
      const send = (data: string) =>
        ws.send(data, (error) => {
          if (error) close();
        });
      let registering = false;
      let authorized: () => Promise<boolean>;
      async function receive(frame: Payload) {
        if (unregister) {
          // A successful reply may cross a cancellation in flight.
          if (cancelled && frame.id === cancelled && frame.version === 1) {
            cancelled = undefined;
            return;
          }
          const current = pending;
          if (
            !current ||
            current.verifying ||
            frame.id !== current.id ||
            frame.version !== 1 ||
            !frame.result ||
            typeof frame.result !== 'object' ||
            Array.isArray(frame.result) ||
            !('ok' in frame.result) ||
            typeof frame.result.ok !== 'boolean'
          )
            return close();
          current.verifying = true;
          if ((await authorized()) && current === pending) current.finish(frame.result as Payload);
          return;
        }
        if (registering || !registration(frame)) return reject();
        registering = true;
        const { context, device } = await identity(frame);
        if (ws.readyState !== WebSocket.OPEN) return;
        authorized = async () => {
          try {
            const next = await identity(frame);
            if (
              ws.readyState === WebSocket.OPEN &&
              next.device?.deviceId === device?.deviceId &&
              dataScopeKey(next.context.scope) === dataScopeKey(context.scope)
            )
              return true;
          } catch {
            // Credentials may have expired or been revoked since the handshake.
          }
          reject();
          return false;
        };
        unregister = deps.deviceExecutors!.register({
          context,
          session: sessionHash(frame.token),
          adapter: frame.adapter,
          ...(device && { grantId: device.deviceId }),
          info: {
            id: randomUUID(),
            name: device?.alias || device?.deviceName || frame.name,
            platform: frame.platform,
          },
          authorized,
          close: reject,
          async call(action, signal) {
            const id = randomUUID();
            const message = JSON.stringify({ version: 1, id, action });
            if (Buffer.byteLength(message) > 16384)
              throw new ApplicationError('invalid_request', 'Device command too large');
            if (!(await authorized())) return unavailable();
            // The transport has one request slot. Discovery must not reject the next input or release.
            if (checkingStatus) await Promise.allSettled([checkingStatus]);
            signal?.throwIfAborted();
            if (ws.readyState !== WebSocket.OPEN) return unavailable();
            if (pending) throw new ApplicationError('conflict', 'Device is busy');
            const result = new Promise<Payload>((resolve, reject) => {
              const cancel = () => {
                cancelled = id;
                if (ws.readyState === WebSocket.OPEN)
                  send(JSON.stringify({ version: 1, cancel: id }));
                pending?.finish();
              };
              const timer = setTimeout(cancel, 20000);
              signal?.addEventListener('abort', cancel, { once: true });
              pending = {
                id,
                finish(result) {
                  clearTimeout(timer);
                  signal?.removeEventListener('abort', cancel);
                  pending = undefined;
                  checkingStatus = undefined;
                  if (result) resolve(result);
                  else reject(new ApplicationError('unavailable', 'Device action outcome unknown'));
                },
              };
              send(message);
            });
            if (action.type === 'status') checkingStatus = result;
            return result;
          },
        });
        clearTimeout(deadline);
        send(JSON.stringify({ version: 1, type: 'ready' }));
      }
      ws.on('message', (raw, binary) => {
        if (binary || (!unregister && raw.toString().length > 16384)) return close();
        void Promise.resolve()
          .then(() => receive(JSON.parse(raw.toString())))
          .catch(reject);
      });
    },
    async close() {
      await Promise.all(
        [...clients].map(
          (ws) =>
            new Promise<void>((resolve) => {
              ws.once('close', () => resolve());
              ws.terminate();
            }),
        ),
      );
    },
  };
}
