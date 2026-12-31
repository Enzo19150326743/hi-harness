import {
  acceptClientHello,
  openEnvelope,
  openPairingRequest,
  ReplayWindow,
  sealEnvelope,
  sealPairingAck,
} from './crypto.js';
import type { Identity, Frame, Session } from './crypto.js';
import type { RawRequest } from './client.js';
import type { HubPairingInvite } from './pairing.js';
export interface DeviceRegistration {
  deviceModel?: string;
  platform?: 'ios' | 'android' | 'web' | 'desktop';
  deviceId: string;
  deviceName: string;
  signPublic: string;
  dhPublic: string;
}
interface HostSession extends Session {
  deviceId: string;
  sendSeq: number;
  replay: ReplayWindow;
}
/** A managed host takes its key set and every authorization decision from its owner. */
export interface DeviceAuthority {
  getDevice(id: string): DeviceRegistration | undefined;
  pair(code: string, device: DeviceRegistration, clientIp: string): Promise<boolean>;
  authorize(device: DeviceRegistration): Promise<void>;
}
type ExecutorIdentity = { adapter: string; name: string; platform: string };
interface Upstream {
  close(): void;
  send?(message: string): void;
}
export interface HostOptions {
  authority: DeviceAuthority;
  hostIdentity: Identity;
  now?: () => number;
  dispatchRpc(
    request: RawRequest & { raw?: boolean; body?: unknown; deviceId: string },
  ): Promise<unknown>;
  openUpstreamSync(options: {
    executor?: ExecutorIdentity;
    cursor?: string;
    agentId?: string;
    mode?: 'invalidate';
    deviceId: string;
    onEvent(event: unknown): void;
    onClose(): void;
  }): Upstream;
}
export type SecureHost = Awaited<ReturnType<typeof createSecureHost>>;

const BLOCK_1H_MS = 60 * 60_000;
const BLOCK_24H_MS = 24 * 60 * 60_000;

export async function createSecureHost({
  authority,
  hostIdentity: identity,
  dispatchRpc,
  openUpstreamSync,
  now = Date.now,
}: HostOptions) {
  if (!authority || !identity) throw new Error('runtime_authority_required');
  const sessions = new Map<string, HostSession>();
  const activeStreamsByDevice = new Map<string, Set<() => void>>();
  const failuresByIp = new Map<
    string,
    { count: number; blockedUntil: number; lastAttemptAt: number }
  >();
  let stopped = false;
  function isIpBlocked(ip: string) {
    if (!ip) return false;
    const entry = failuresByIp.get(ip);
    if (!entry) return false;
    if (entry.blockedUntil && entry.blockedUntil > now()) return true;
    if (now() - entry.lastAttemptAt >= BLOCK_24H_MS) failuresByIp.delete(ip);
    return false;
  }

  function recordFailure(ip: string) {
    if (!ip) return;
    if (failuresByIp.size >= 4096 && !failuresByIp.has(ip))
      failuresByIp.delete(failuresByIp.keys().next().value!);
    const current = failuresByIp.get(ip) ?? { count: 0, blockedUntil: 0, lastAttemptAt: 0 };
    const count = current.count + 1;
    let blockedUntil = current.blockedUntil;
    if (count >= 5) blockedUntil = now() + BLOCK_24H_MS;
    else if (count >= 3) blockedUntil = now() + BLOCK_1H_MS;
    failuresByIp.set(ip, { count, blockedUntil, lastAttemptAt: now() });
  }

  function resetFailures(ip: string) {
    if (ip) failuresByIp.delete(ip);
  }

  function blockedList() {
    const t = now();
    const list = [];
    for (const [ip, entry] of failuresByIp.entries()) {
      if (entry.blockedUntil > t) {
        list.push({
          ip,
          failures: entry.count,
          blockedUntil: new Date(entry.blockedUntil).toISOString(),
        });
      }
    }
    return list;
  }

  function unblockIp(ip: string) {
    return failuresByIp.delete(ip);
  }

  function createPairInvite(
    {
      relayUrl,
      directUrl,
      tlsFingerprintSha256,
      hostName,
    }: {
      relayUrl?: string;
      directUrl?: string;
      tlsFingerprintSha256?: string;
      hostName?: string;
    },
    issued: { pairingCode: string; expiresAt: string },
  ): HubPairingInvite {
    if (!issued) throw new Error('identity_pairing_required');
    const cleanHostName = typeof hostName === 'string' ? hostName.trim().slice(0, 64) : '';
    return {
      v: 1,
      transport: directUrl ? 'direct-e2ee' : 'hub',
      hostId: identity.id,
      hostName: cleanHostName || 'Runtime',
      hostSignPublic: identity.signPublic,
      hostDhPublic: identity.dhPublic,
      pairCode: issued.pairingCode,
      expiresAt: issued.expiresAt,
      ...(relayUrl ? { relayUrl } : {}),
      ...(directUrl ? { directUrl } : {}),
      ...(tlsFingerprintSha256 ? { tlsFingerprintSha256 } : {}),
    };
  }

  function disconnectDevice(deviceId: string) {
    for (const [sid, session] of sessions.entries()) {
      if (session.deviceId === deviceId) sessions.delete(sid);
    }
    const closers = activeStreamsByDevice.get(deviceId);
    if (closers) {
      for (const close of [...closers]) close();
      activeStreamsByDevice.delete(deviceId);
    }
  }

  /** Handle a single HTTP/Relay RPC envelope (pair_req | client_hello | rpc_req). */
  async function handleRpcEnvelope(envelope: Frame, clientIp = '') {
    if (stopped) return { status: 503, body: { error: 'closed' } };
    if (isIpBlocked(clientIp)) {
      return { status: 429, body: { error: 'ip_blocked' } };
    }

    if (envelope?.type === 'pair_req') {
      try {
        const req = await openPairingRequest({ hostIdentity: identity, envelope });
        const device = {
          deviceId: req.deviceId,
          signPublic: req.deviceSignPublic,
          dhPublic: req.deviceDhPublic,
          deviceName: req.deviceName,
          ...(req.platform ? { platform: req.platform } : {}),
          deviceModel: req.deviceModel,
        };
        const ack = await sealPairingAck({
          hostIdentity: identity,
          clientEphPub: req.clientEphPub,
          deviceId: req.deviceId,
          ok: true,
        });
        if (stopped) throw new Error('closed');
        if (!(await authority.pair(req.pairCode, device, clientIp))) {
          recordFailure(clientIp);
          return {
            status: 200,
            body: await sealPairingAck({
              hostIdentity: identity,
              clientEphPub: req.clientEphPub,
              deviceId: req.deviceId,
              ok: false,
              error: 'invalid_or_expired_pair_code',
            }),
          };
        }
        resetFailures(clientIp);
        disconnectDevice(req.deviceId);
        return { status: 200, body: ack };
      } catch {
        recordFailure(clientIp);
        return { status: 400, body: { error: 'invalid_pairing_request' } };
      }
    }

    if (envelope?.type === 'client_hello') {
      const device = authority.getDevice(envelope.deviceId);
      if (!device) {
        recordFailure(clientIp);
        return { status: 403, body: { error: 'untrusted_device' } };
      }
      try {
        const accepted = await acceptClientHello({
          hostIdentity: identity,
          deviceKey: device,
          clientHello: envelope,
        });
        await authority.authorize(device);
        if (stopped || authority.getDevice(device.deviceId) !== device) throw new Error('revoked');
        if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value!);
        resetFailures(clientIp);
        sessions.set(accepted.sessionId, {
          sessionId: accepted.sessionId,
          deviceId: device.deviceId,
          keys: accepted.keys,
          replay: new ReplayWindow(64),
          sendSeq: 0,
        });
        return { status: 200, body: accepted.serverHello };
      } catch (error) {
        if ((error as { status?: number })?.status === 503)
          return { status: 503, body: { error: 'device_session_unavailable' } };
        recordFailure(clientIp);
        return { status: 401, body: { error: 'handshake_failed' } };
      }
    }

    if (envelope?.type === 'rpc_req') {
      const session = sessions.get(envelope.sessionId);
      if (!session || !authority.getDevice(session.deviceId)) {
        return { status: 401, body: { error: 'session_unknown' } };
      }
      let reqPayload: RawRequest & { raw?: boolean; body?: unknown };
      try {
        reqPayload = (await openEnvelope({
          key: session.keys.c2sKey,
          envelope,
          expectedType: 'rpc_req',
          expectedSessionId: envelope.sessionId,
          expectedHostId: identity.id,
          expectedDeviceId: session.deviceId,
          expectedDirection: 'c2s',
          replayWindow: session.replay,
        })) as typeof reqPayload;
      } catch (err) {
        return {
          status: 400,
          body: {
            error:
              err instanceof Error && err.message === 'replay_detected'
                ? 'replay_detected'
                : 'invalid_envelope',
          },
        };
      }

      let resPayload;
      try {
        const device = authority.getDevice(session.deviceId);
        if (!device) return { status: 401, body: { error: 'session_unknown' } };
        await authority.authorize(device);
        if (sessions.get(session.sessionId) !== session) throw new Error('revoked');
        const result = await dispatchRpc({ ...reqPayload, deviceId: session.deviceId });
        resPayload = { ok: true, status: 200, body: result };
      } catch (err) {
        resPayload = {
          ok: false,
          status: (err as { status?: number })?.status ?? 500,
          error: err instanceof Error ? err.message : 'rpc_failed',
        };
      }

      if (sessions.get(session.sessionId) !== session)
        return { status: 401, body: { error: 'session_unknown' } };
      const seq = ++session.sendSeq;
      const sealed = await sealEnvelope({
        key: session.keys.s2cKey,
        type: 'rpc_res',
        sessionId: envelope.sessionId,
        hostId: identity.id,
        deviceId: session.deviceId,
        direction: 's2c',
        seq,
        payload: { ...resPayload, requestSeq: envelope.seq },
      });
      return { status: 200, body: sealed };
    }

    return { status: 400, body: { error: 'unsupported_envelope_type' } };
  }

  /** Attach an E2EE sync stream (from either Direct WSS or Hub Relay WSS). */
  function attachSyncStream({
    send,
    close,
    clientIp = '',
  }: {
    send(frame: Frame): void;
    close(): void;
    clientIp?: string;
  }) {
    let streamSession: HostSession | undefined;
    let upstream: Upstream | null = null;
    let response = '';
    let closed = false;
    const replay = new ReplayWindow(1);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      try {
        upstream?.close();
      } catch {}
      upstream = null;
      if (streamSession) {
        const set = activeStreamsByDevice.get(streamSession.deviceId);
        set?.delete(cleanup);
        if (set?.size === 0) activeStreamsByDevice.delete(streamSession.deviceId);
      }
      try {
        close();
      } catch {}
    };

    let sendQueue = Promise.resolve();
    const sendSealed = (payload: unknown) => {
      sendQueue = sendQueue
        .then(async () => {
          if (closed || !streamSession) return;
          const seq = ++streamSession.sendSeq;
          const env = await sealEnvelope({
            key: streamSession.keys.s2cKey,
            type: 'sync_frame',
            sessionId: streamSession.sessionId,
            hostId: identity.id,
            deviceId: streamSession.deviceId,
            direction: 's2c',
            seq,
            payload,
          });
          if (!closed) send(env);
        })
        .catch(() => cleanup());
      return sendQueue;
    };

    let recvQueue = Promise.resolve();
    const handleFrame = async (frame: Frame) => {
      if (closed) return;
      if (isIpBlocked(clientIp)) {
        send({ type: 'error', code: 'ip_blocked', message: 'Too many failed attempts' });
        cleanup();
        return;
      }
      if (!streamSession && frame?.type === 'client_hello') {
        const device = authority.getDevice(frame.deviceId);
        if (!device) {
          recordFailure(clientIp);
          send({ type: 'error', code: 'untrusted_device', message: 'Device is not trusted' });
          cleanup();
          return;
        }
        try {
          const accepted = await acceptClientHello({
            hostIdentity: identity,
            deviceKey: device,
            clientHello: frame,
          });
          await authority.authorize(device);
          if (stopped || closed || authority.getDevice(device.deviceId) !== device)
            return cleanup();
          resetFailures(clientIp);
          streamSession = {
            replay,
            sessionId: accepted.sessionId,
            deviceId: device.deviceId,
            keys: accepted.keys,
            sendSeq: 0,
          };
          let set = activeStreamsByDevice.get(device.deviceId);
          if (!set) {
            set = new Set();
            activeStreamsByDevice.set(device.deviceId, set);
          }
          set.add(cleanup);
          send(accepted.serverHello);
        } catch {
          recordFailure(clientIp);
          send({ type: 'error', code: 'handshake_failed', message: 'Handshake failed' });
          cleanup();
        }
        return;
      }

      if (!streamSession || frame?.type !== 'sync_frame') {
        cleanup();
        return;
      }

      try {
        const msg = (await openEnvelope({
          key: streamSession.keys.c2sKey,
          envelope: frame,
          expectedType: 'sync_frame',
          expectedSessionId: streamSession.sessionId,
          expectedHostId: identity.id,
          expectedDeviceId: streamSession.deviceId,
          expectedDirection: 'c2s',
          replayWindow: replay,
        })) as {
          type: string;
          executor?: ExecutorIdentity;
          part?: string;
          end?: boolean;
          cursor?: string;
          agentId?: string;
          mode?: 'invalidate';
        };
        const device = authority.getDevice(streamSession.deviceId);
        if (!device) return cleanup();
        if (msg.type === 'executor_data') {
          if (
            !upstream?.send ||
            typeof msg.part !== 'string' ||
            !msg.part ||
            typeof msg.end !== 'boolean'
          )
            return cleanup();
          response += msg.part;
          if (response.length > 6 * 1024 * 1024) return cleanup();
          if (!msg.end) return;
          await authority.authorize(device);
          if (!closed) upstream.send(response);
          response = '';
          return;
        }
        await authority.authorize(device);
        if (closed) return;
        if (msg.type === 'auth' && !upstream) {
          upstream = openUpstreamSync({
            ...(msg.executor && { executor: msg.executor }),
            ...(msg.cursor ? { cursor: msg.cursor } : {}),
            ...(typeof msg.agentId === 'string' ? { agentId: msg.agentId } : {}),
            ...(msg.mode === 'invalidate' ? { mode: msg.mode } : {}),
            deviceId: streamSession.deviceId,
            onEvent: (event) => {
              void sendSealed(event);
            },
            onClose: () => cleanup(),
          });
        } else if (msg.type === 'ping') {
          await sendSealed({ type: 'pong' });
        }
      } catch {
        cleanup();
      }
    };
    return {
      onFrame(frame: Frame) {
        recvQueue = recvQueue.then(() => handleFrame(frame));
        return recvQueue;
      },
      close: cleanup,
    };
  }

  return {
    hostId: identity.id,
    createPairInvite,
    isOnline: (deviceId: string) => (activeStreamsByDevice.get(deviceId)?.size ?? 0) > 0,
    disconnectDevice,
    blockedList,
    unblockIp,
    handleRpcEnvelope,
    attachSyncStream,
    closeAll() {
      stopped = true;
      sessions.clear();
      for (const set of activeStreamsByDevice.values()) {
        for (const close of [...set]) close();
      }
      activeStreamsByDevice.clear();
    },
  };
}
