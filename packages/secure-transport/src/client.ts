import {
  computeIdentityId,
  createClientHello,
  finishClientHandshake,
  openEnvelope,
  openPairingAck,
  ReplayWindow,
  sealEnvelope,
  sealPairingRequest,
} from './crypto.js';
import {
  createSyncConnection,
  type ChatTransport,
  type SyncTransport,
  type SyncSocket,
} from '@hi-harness/client-sdk';
import type { SyncServerMessage } from '@hi-harness/contracts';
import type { Frame, DeviceIdentity, Session } from './crypto.js';
import type { WireChannel } from './wire-channel.js';
import { createExecutorReceiver, type ExecutorOptions } from './executor.js';
export * from './executor.js';
export interface RawRequest {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  responseType?: 'text' | 'base64';
}
export interface RawResponse {
  status: number;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
}
interface ClientOptions {
  hostId: string;
  hostSignPublic: string;
  deviceIdentity: DeviceIdentity;
  channel: WireChannel;
}

/**
 * Pair a new device with a Runtime Host over any WireChannel (Direct or Zero-Knowledge Hub).
 * The pairCode and device identity are sealed under the host's pinned X25519 public key.
 */
export async function pairDevice({
  hostId,
  hostSignPublic,
  hostDhPublic,
  pairCode,
  deviceIdentity,
  deviceName = 'Unknown Device',
  deviceModel,
  platform,
  channel,
  signal,
}: ClientOptions & {
  hostDhPublic: string;
  pairCode: string;
  deviceName?: string;
  deviceModel?: string;
  platform?: 'ios' | 'android' | 'web' | 'desktop';
  signal?: AbortSignal;
}) {
  if ((await computeIdentityId(hostSignPublic)) !== hostId) throw new Error('host_id_mismatch');
  const { envelope, ephPrivateKey } = await sealPairingRequest({
    hostId,
    hostDhPublic,
    pairCode,
    deviceIdentity,
    deviceName,
    ...(platform ? { platform } : {}),
    ...(deviceModel ? { deviceModel } : {}),
  });
  const response = await channel.exchange(envelope, signal);
  if (response.type !== 'pair_ack') throw new Error('invalid_pairing_ack');
  const ack = await openPairingAck({
    hostId,
    hostSignPublic,
    hostDhPublic,
    ephPrivateKey,
    ephPub: envelope.ephPub,
    envelope: response,
  });
  if (ack.deviceId !== deviceIdentity.id) throw new Error('device_id_mismatch');
  if (!ack.ok) {
    throw new Error(ack.error ?? 'pairing_rejected');
  }
  return {
    hostId,
    hostSignPublic,
    hostDhPublic,
    deviceId: deviceIdentity.id,
  };
}

/**
 * Create an E2EE SecureTransport implementing @hi-harness/client-sdk's ChatTransport and SyncTransport.
 * Works identically over Direct LAN channels and untrusted Hub relay channels.
 */
export async function createSecureTransport({
  hostId,
  hostSignPublic,
  deviceIdentity,
  channel,
  rekeyEvery = 10000,
  agentId,
  syncMode,
}: ClientOptions & { rekeyEvery?: number; agentId?: string; syncMode?: 'invalidate' }) {
  type RpcSession = Session & { seq: number; replay: ReplayWindow };
  let session: RpcSession | undefined;
  let handshaking: Promise<RpcSession> | undefined;
  let closed = false;
  const activeStreams = new Set<SyncSocket>();
  const controller = new AbortController();
  async function handshake() {
    if (closed) throw new Error('transport_closed');
    return (handshaking ??= (async () => {
      const { message, state } = await createClientHello({ deviceIdentity, hostId });
      const serverHello = await channel.exchange(message, controller.signal);
      if (serverHello.type !== 'server_hello') throw new Error('invalid_server_hello');
      const established = await finishClientHandshake({
        hostId,
        hostSignPublic,
        deviceIdentity,
        clientState: state,
        serverHello,
      });
      if (closed) throw new Error('transport_closed');
      return (session = { ...established, seq: 0, replay: new ReplayWindow() });
    })().finally(() => {
      handshaking = undefined;
    }));
  }
  await handshake();
  async function rpc(
    input: RawRequest & { body?: unknown; raw?: boolean },
    signal = controller.signal,
    retry = true,
  ): Promise<unknown> {
    if (closed) throw new Error('transport_closed');
    // Keep in-flight responses tied to their original key and replay window across rekeys.
    const current = session && session.seq < rekeyEvery ? session : await handshake();
    const seq = ++current.seq;
    const envelope = await sealEnvelope({
      key: current.keys.c2sKey,
      type: 'rpc_req',
      sessionId: current.sessionId,
      hostId,
      deviceId: deviceIdentity.id,
      direction: 'c2s',
      seq,
      payload: input,
    });
    let response: Frame;
    try {
      response = await channel.exchange(envelope, signal);
    } catch (error) {
      const { status, code } = (error ?? {}) as { status?: number; code?: string };
      const expired = status === 401 && code === 'session_unknown';
      const unavailable = channel.multiple && (!status || status === 408 || status >= 500);
      if (retry && !signal.aborted && input.method === 'GET' && (expired || unavailable)) {
        if (session === current) await handshake();
        return rpc(input, signal, false);
      }
      throw error;
    }
    if (response.type !== 'rpc_res') throw new Error('invalid_rpc_response');
    const res = (await openEnvelope({
      key: current.keys.s2cKey,
      envelope: response,
      expectedType: 'rpc_res',
      expectedSessionId: current.sessionId,
      expectedHostId: hostId,
      expectedDeviceId: deviceIdentity.id,
      expectedDirection: 's2c',
      replayWindow: current.replay,
    })) as { ok: boolean; status: number; body: unknown; error?: string; requestSeq?: number };
    if (res.requestSeq !== undefined && res.requestSeq !== seq)
      throw new Error('response_mismatch');
    if (!res.ok)
      throw Object.assign(new Error(res.error ?? 'gateway_http_' + res.status), {
        status: res.status,
      });
    return res.body;
  }
  /** @hi-harness/client-sdk SyncTransport implementation over E2EE stream frames. */
  const connections = new Set<ReturnType<typeof createSyncConnection>>();
  function forAgent(agentId?: string) {
    function openStream(
      cursor: string | undefined,
      receiver: Parameters<SyncTransport>[1] | undefined,
      executor?: ExecutorOptions,
    ) {
      if (closed) throw new Error('transport_closed');
      let streamClosed = false;
      let waitingForPong = false;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      let streamSessionId = '';
      let streamKeys: Session['keys'] | undefined;
      let streamSendSeq = 0;
      const streamReplay = new ReplayWindow(1); // Strict monotonic on ordered sync stream
      let clientState: Awaited<ReturnType<typeof createClientHello>>['state'] | undefined;

      function fail(err: unknown) {
        if (streamClosed) return;
        handle.close();
        receiver?.error(err instanceof Error ? err : new Error('sync_failed'));
        receiver?.close();
      }
      let sendQueue = Promise.resolve();
      const sendEncrypted = (payload: unknown) => {
        sendQueue = sendQueue
          .then(async () => {
            if (streamClosed || !streamKeys) return;
            const seq = ++streamSendSeq;
            const env = await sealEnvelope({
              key: streamKeys.c2sKey,
              type: 'sync_frame',
              sessionId: streamSessionId,
              hostId,
              deviceId: deviceIdentity.id,
              direction: 'c2s',
              seq,
              payload,
            });
            if (!streamClosed) rawStream.send(env);
          })
          .catch(fail);
        return sendQueue;
      };

      // Direct encrypted sockets accept 16 KiB including the sealed envelope.
      const device =
        executor &&
        createExecutorReceiver(
          {
            ...executor,
            onClose() {
              handle.close();
              executor.onClose();
            },
          },
          (frame) => {
            const data = JSON.stringify(frame);
            for (let offset = 0; offset < data.length; ) {
              let part = data.slice(offset, offset + 8000);
              while (new TextEncoder().encode(JSON.stringify(part)).length > 10500)
                part = part.slice(0, part.length >> 1);
              offset += part.length;
              void sendEncrypted({ type: 'executor_data', part, end: offset === data.length });
            }
          },
        );
      let recvQueue = Promise.resolve();
      const handleStreamFrame = async (frame: Frame) => {
        if (streamClosed) return;
        try {
          if (clientState && !streamKeys && frame?.type === 'server_hello') {
            const established = await finishClientHandshake({
              hostId,
              hostSignPublic,
              deviceIdentity,
              clientState,
              serverHello: frame,
            });
            clientState = undefined;
            streamSessionId = established.sessionId;
            streamKeys = established.keys;
            await sendEncrypted({
              type: 'auth',
              ...(agentId ? { agentId } : {}),
              ...(executor
                ? {
                    executor: {
                      adapter: executor.adapter,
                      platform: executor.platform,
                      name: executor.name,
                    },
                  }
                : syncMode
                  ? { mode: syncMode }
                  : {}),
              ...(cursor ? { cursor } : {}),
            });
            return;
          }
          if (!streamKeys && frame.type === 'error') {
            receiver?.message({
              type: 'error',
              code: frame.code === 'untrusted_device' ? 'device_revoked' : 'unauthenticated',
              message: 'Sync authentication failed',
              requestId: deviceIdentity.id,
            });
            handle.close();
            receiver?.close();
            return;
          }
          if (!streamKeys || frame.type !== 'sync_frame') throw new Error('sync_auth_failed');
          const event = await openEnvelope({
            key: streamKeys.s2cKey,
            envelope: frame,
            expectedType: 'sync_frame',
            expectedSessionId: streamSessionId,
            expectedHostId: hostId,
            expectedDeviceId: deviceIdentity.id,
            expectedDirection: 's2c',
            replayWindow: streamReplay,
          });
          if (streamClosed) return;
          const message = event as SyncServerMessage;
          if (message.type === 'pong') waitingForPong = false;
          if (device) {
            if (message.type !== 'pong') device.message(message);
          } else receiver?.message(message);
        } catch (err) {
          fail(err);
        }
      };

      const rawStream = channel.openStream({
        async onOpen() {
          try {
            const hello = await createClientHello({ deviceIdentity, hostId });
            clientState = hello.state;
            if (!streamClosed) rawStream.send(hello.message);
          } catch (err) {
            fail(err);
          }
        },
        onFrame(frame) {
          recvQueue = recvQueue.then(() => handleStreamFrame(frame));
        },
        onError(err) {
          fail(err);
        },
        onClose() {
          void recvQueue.then(() => {
            if (!streamClosed) {
              streamClosed = true;
              clearInterval(heartbeat);
              activeStreams.delete(handle);
              device?.close();
              receiver?.close();
            }
          });
        },
      });

      const handle = {
        ping() {
          void sendEncrypted({ type: 'ping' });
        },
        close() {
          if (streamClosed) return;
          streamClosed = true;
          clearInterval(heartbeat);
          activeStreams.delete(handle);
          rawStream.close();
          device?.close();
        },
      };
      heartbeat = setInterval(() => {
        if (!streamKeys || waitingForPong) return fail(new Error('sync_timeout'));
        waitingForPong = true;
        handle.ping();
      }, 15000);
      activeStreams.add(handle);
      return handle;
    }

    const sync: SyncTransport = (cursor, receiver) => openStream(cursor, receiver);
    function openExecutor(options: ExecutorOptions) {
      return openStream(undefined, undefined, options);
    }
    const chat: ChatTransport = {
      request: (path, method = 'GET', body) =>
        rpc({ path, method, body, ...(agentId ? { headers: { 'X-Agent-Id': agentId } } : {}) }),
      connect(options) {
        if (closed) throw new Error('transport_closed');
        const connection = createSyncConnection(sync, {
          ...options,
          onState(state) {
            if (state === 'disconnected') connections.delete(connection);
            options.onState(state);
          },
        });
        connections.add(connection);
        return connection;
      },
    };
    return { chat, sync, openExecutor };
  }
  const { chat, sync } = forAgent(agentId);
  return {
    hostId,
    deviceId: deviceIdentity.id,
    forAgent,
    async requestRaw(input: RawRequest, signal?: AbortSignal): Promise<RawResponse> {
      if (!signal) return rpc({ ...input, raw: true }) as Promise<RawResponse>;
      const request = new AbortController();
      const abort = () => request.abort();
      if (signal.aborted) abort();
      signal.addEventListener('abort', abort);
      controller.signal.addEventListener('abort', abort);
      try {
        return (await rpc({ ...input, raw: true }, request.signal)) as RawResponse;
      } finally {
        signal.removeEventListener('abort', abort);
        controller.signal.removeEventListener('abort', abort);
      }
    },
    get sessionId() {
      return session?.sessionId ?? null;
    },
    get channelKind() {
      return channel.kind;
    },
    chat,
    sync,
    async rekey() {
      await handshake();
    },
    close() {
      closed = true;
      session = undefined;
      controller.abort();
      for (const connection of connections) connection.close();
      connections.clear();
      for (const s of [...activeStreams]) s.close();
      activeStreams.clear();
    },
  };
}
