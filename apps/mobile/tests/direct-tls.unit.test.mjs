import test from 'node:test';
import { attachAndroidExecutor } from '../dist/session/android-executor.js';
import assert from 'node:assert/strict';
import {
  createAuthenticatedTransportWithNative,
  createDirectE2eeChannel,
  DirectTlsError,
  assertSecureDirectUrl,
  assertValidDirectTlsTrust,
  createDirectTlsFetchWithNative,
  createDirectTlsSyncTransportWithNative,
} from '../dist/transport/direct-tls-core.js';

const VALID_PIN = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function createMockNative() {
  const calls = {
    requests: [],
    cancelled: [],
    openedSockets: [],
    sentFrames: [],
    closedSockets: [],
  };
  const listeners = new Map();
  let nextResponse = {
    status: 200,
    headers: { 'content-type': 'application/json' },
    bodyText: '{"ok":true}',
  };

  const emit = (eventName, payload) => {
    for (const fn of listeners.get(eventName) ?? []) fn(payload);
  };

  const nativeModule = {
    async request(options) {
      calls.requests.push(options);
      if (typeof nextResponse === 'function') return nextResponse(options);
      return nextResponse;
    },
    cancelRequest(requestId) {
      calls.cancelled.push(requestId);
    },
    async openSocket(options) {
      calls.openedSockets.push(options);
      return true;
    },
    async sendSocket(socketId, text) {
      calls.sentFrames.push({ socketId, text });
      return true;
    },
    closeSocket(socketId, code, reason) {
      calls.closedSockets.push({ socketId, code, reason });
    },
    clearTrustSessions() {},
    addListener(eventName, listener) {
      if (!listeners.has(eventName)) listeners.set(eventName, new Set());
      listeners.get(eventName).add(listener);
      return {
        remove() {
          listeners.get(eventName)?.delete(listener);
        },
      };
    },
  };

  return {
    nativeModule,
    calls,
    emit,
    setNextResponse(res) {
      nextResponse = res;
    },
  };
}

test('assertValidDirectTlsTrust strictly separates pin and ca modes', () => {
  assert.doesNotThrow(() =>
    assertValidDirectTlsTrust({ trustMode: 'pin', tlsFingerprintSha256: VALID_PIN }),
  );
  assert.doesNotThrow(() => assertValidDirectTlsTrust({ trustMode: 'ca' }));
  assert.throws(
    () => assertValidDirectTlsTrust({ trustMode: 'pin', tlsFingerprintSha256: 'short' }),
    DirectTlsError,
  );
  assert.throws(
    () => assertValidDirectTlsTrust({ trustMode: 'ca', tlsFingerprintSha256: VALID_PIN }),
    DirectTlsError,
  );
});

test('createDirectTlsFetchWithNative enforces HTTPS, blocks redirects, and wires AbortSignal', async () => {
  const { nativeModule, calls, setNextResponse } = createMockNative();
  const pinnedFetch = createDirectTlsFetchWithNative(nativeModule, {
    trustMode: 'pin',
    tlsFingerprintSha256: VALID_PIN,
  });

  // Plaintext HTTP rejected
  await assert.rejects(
    () => pinnedFetch('http://192.168.1.10:7443/v1/me'),
    (err) => err instanceof DirectTlsError && err.code === 'insecure_scheme',
  );

  // Normal HTTPS JSON succeeds with pin forwarded
  const res = await pinnedFetch('https://192.168.1.10:7443/v1/me', {
    method: 'POST',
    headers: { Authorization: 'Bearer tok' },
    body: '{"hello":1}',
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(calls.requests[0].trustMode, 'pin');
  assert.equal(calls.requests[0].pinnedFingerprint, VALID_PIN);

  // HTTP 307 redirect blocked
  setNextResponse({ status: 307, headers: { location: 'https://evil.example' }, bodyText: '' });
  await assert.rejects(
    () => pinnedFetch('https://192.168.1.10:7443/v1/devices/login', { method: 'POST' }),
    (err) => err instanceof DirectTlsError && err.code === 'redirect_blocked',
  );

  // AbortSignal triggers cancelRequest
  const controller = new AbortController();
  setNextResponse(
    (opts) =>
      new Promise((_resolve, reject) => {
        setTimeout(() => {
          controller.abort();
          reject({ code: 'aborted', message: 'cancelled' });
        }, 5);
        assert.ok(opts.requestId);
      }),
  );
  await assert.rejects(
    () => pinnedFetch('https://192.168.1.10:7443/v1/status', { signal: controller.signal }),
    (err) => err instanceof DirectTlsError && err.code === 'aborted',
  );
  assert.equal(calls.cancelled.length, 1);
});

test('createDirectTlsSyncTransportWithNative sends auth frame on open and forwards messages', async () => {
  const { nativeModule, calls, emit } = createMockNative();
  assert.throws(
    () => assertSecureDirectUrl('ws://192.168.1.10:7443/v1/sync', 'wss:'),
    DirectTlsError,
  );

  const transport = createDirectTlsSyncTransportWithNative(
    nativeModule,
    'https://192.168.1.10:7443',
    { trustMode: 'pin', tlsFingerprintSha256: VALID_PIN },
    { token: 'dev-secret', agentId: 'agent-1', mode: 'invalidate' },
  );

  const received = [];
  let closedCount = 0;
  const socket = transport('cursor-42', {
    message: (msg) => received.push(msg),
    close: () => closedCount++,
    error: (err) => assert.fail(`unexpected error: ${err.message}`),
  });

  await Promise.resolve();
  assert.equal(calls.openedSockets.length, 1);
  const { socketId, url, trustMode, pinnedFingerprint } = calls.openedSockets[0];
  assert.equal(url, 'wss://192.168.1.10:7443/v1/sync');
  assert.equal(trustMode, 'pin');
  assert.equal(pinnedFingerprint, VALID_PIN);

  emit('onSocketOpen', { socketId });
  await Promise.resolve();
  assert.equal(calls.sentFrames.length, 1);
  assert.deepEqual(JSON.parse(calls.sentFrames[0].text), {
    type: 'auth',
    token: 'dev-secret',
    agentId: 'agent-1',
    mode: 'invalidate',
    cursor: 'cursor-42',
  });

  // Messages for other sockets are ignored
  emit('onSocketMessage', { socketId: 'other-id', data: '{"type":"ready"}' });
  emit('onSocketMessage', { socketId, data: '{"type":"ready"}' });
  assert.deepEqual(received, [{ type: 'ready' }]);

  socket.ping();
  assert.equal(JSON.parse(calls.sentFrames[1].text).type, 'ping');

  socket.close();
  assert.equal(calls.closedSockets.length, 1);
  assert.equal(closedCount, 0);
});

test('iOS trust challenge cancellation is distinct from a caller abort', async () => {
  const { nativeModule, setNextResponse } = createMockNative();
  const request = createDirectTlsFetchWithNative(nativeModule, {
    trustMode: 'pin',
    tlsFingerprintSha256: VALID_PIN,
  });
  setNextResponse(() => {
    throw Object.assign(new Error('Request aborted'), { code: 'aborted' });
  });
  await assert.rejects(request('https://test.example'), { code: 'tls_interrupted' });
  await assert.rejects(request('https://test.example', { signal: AbortSignal.abort() }), {
    code: 'aborted',
  });
});

test('Direct E2EE applies the same trust to native RPC and unwrapped sync frames', async () => {
  for (const pin of [VALID_PIN, undefined]) {
    const { nativeModule, calls, emit } = createMockNative();
    const channel = createDirectE2eeChannel(
      nativeModule,
      'https://server.example',
      'host',
      'device',
      pin,
    );
    const hello = { type: 'client_hello' };
    await channel.exchange(hello);
    const request = calls.requests[0];
    assert.equal(request.url, 'https://server.example/v1/e2ee/rpc');
    assert.deepEqual(JSON.parse(request.bodyText), hello);
    const frames = [];
    const stream = channel.openStream({
      onOpen: () => stream.send(hello),
      onFrame: (frame) => frames.push(frame),
      onError: assert.fail,
      onClose: assert.fail,
    });
    const socket = calls.openedSockets[0];
    assert.equal(socket.url, 'wss://server.example/v1/e2ee/stream');
    for (const options of [socket, request]) {
      assert.equal(options.trustMode, pin ? 'pin' : 'ca');
      assert.equal(options.pinnedFingerprint, pin);
    }
    const { socketId } = socket;
    emit('onSocketOpen', { socketId });
    assert.deepEqual(calls.sentFrames, [{ socketId, text: JSON.stringify(hello) }]);
    emit('onSocketMessage', { socketId, data: '{"type":"server_hello"}' });
    stream.close();
    emit('onSocketMessage', { socketId, data: '{}' });
    assert.deepEqual(frames, [{ type: 'server_hello' }]);
  }
});

test('a paired Android executor stays connected across changes in system availability', async (t) => {
  const { nativeModule, calls, emit } = createMockNative();
  const config = {
    baseUrl: 'https://runtime.example:8443/',
    token: 'test-session',
    agentId: 'agent-1',
    trust: { trustMode: 'pin', tlsFingerprintSha256: VALID_PIN },
  };
  const create = (options = {}) =>
    createAuthenticatedTransportWithNative(nativeModule, { ...config, ...options });
  assert.equal(attachAndroidExecutor(create(), 'pairing', 'Phone'), undefined);
  let accessibility = false;
  let reset = false;
  const screen = { appId: 'org.example.launcher', windowId: 0, width: 1080, height: 2400 };
  const frame = { ...screen, tree: 'Home', image: { mimeType: 'image/jpeg', data: 'AA==' } };
  const blocked = {
    ok: false,
    error: 'App did not receive focus',
    foregroundAppId: screen.appId,
    windows: [screen],
  };
  const executor = {
    async execute(action) {
      const command = JSON.parse(action);
      if (command.type === 'status')
        return JSON.stringify({ ok: true, accessibility, unlocked: true });
      if (!accessibility) return JSON.stringify({ ok: false, error: 'accessibility_required' });
      if (command.type === 'open') return JSON.stringify(blocked);
      if (command.type === 'key') {
        assert.deepEqual(command, { type: 'key', key: 'home' });
        return JSON.stringify({ ok: true });
      }
      if (command.type === 'observe') {
        assert.deepEqual(command, { type: 'observe' });
        return JSON.stringify({ ok: true, ...frame });
      }
      assert.deepEqual(command, { type: 'apps' });
      return JSON.stringify({ ok: true, apps: [] });
    },
    reset() {
      reset = true;
    },
  };
  const previous = globalThis.expo;
  globalThis.expo = { modules: { HhComputerUse: executor } };
  t.after(() => {
    globalThis.expo = previous;
  });
  assert.equal(attachAndroidExecutor(create(), 'password', 'Phone'), undefined);
  assert.equal(attachAndroidExecutor(create(), undefined, 'Phone'), undefined);
  assert.equal(create({ agentId: undefined }).openExecutor, undefined);
  assert.equal(
    create({ baseUrl: 'http://127.0.0.1', allowInsecureLoopbackHttp: true }).openExecutor,
    undefined,
  );
  const stop = attachAndroidExecutor(create(), 'pairing', 'Phone');
  assert.equal(calls.openedSockets.length, 1);
  const { socketId, url, trustMode, pinnedFingerprint } = calls.openedSockets[0];
  assert.equal(url, 'wss://runtime.example:8443/v1/devices/executor');
  assert.equal(trustMode, 'pin');
  assert.equal(pinnedFingerprint, VALID_PIN);
  emit('onSocketOpen', { socketId });
  assert.deepEqual(JSON.parse(calls.sentFrames[0].text), {
    version: 1,
    type: 'auth',
    token: config.token,
    agentId: config.agentId,
    adapter: 'hi-cua',
    platform: 'android',
    name: 'Phone',
  });
  const receive = (frame) => emit('onSocketMessage', { socketId, data: JSON.stringify(frame) });
  receive({ version: 1, type: 'ready' });
  const request = async (type, result, fields = {}) => {
    const id = String(calls.sentFrames.length);
    receive({ version: 1, id, action: { type, ...fields } });
    await new Promise(setImmediate);
    assert.deepEqual(JSON.parse(calls.sentFrames.at(-1).text), { version: 1, id, result });
  };
  await request('status', { ok: true, accessibility: false, unlocked: true });
  await request('apps', { ok: false, error: 'accessibility_required' });
  accessibility = true;
  await request('apps', { ok: true, apps: [] });
  await request('open', blocked, { appId: 'org.example.test' });
  await request('key', { ok: true }, { key: 'home' });
  await request('observe', { ok: true, ...frame });
  assert.equal(calls.openedSockets.length, 1);
  assert.equal(reset, false);
  stop();
  assert.equal(reset, true);
  assert.equal(calls.closedSockets[0].socketId, socketId);

  const stopCa = attachAndroidExecutor(create({ trust: { trustMode: 'ca' } }), 'pairing', 'Phone');
  assert.equal(calls.openedSockets[1].trustMode, 'ca');
  assert.equal(Object.hasOwn(calls.openedSockets[1], 'pinnedFingerprint'), false);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  emit('onSocketClose', { socketId: calls.openedSockets[1].socketId, code: 1006 });
  t.mock.timers.tick(1000);
  assert.equal(calls.openedSockets.length, 3);
  emit('onSocketClose', { socketId: calls.openedSockets[2].socketId, code: 1008 });
  t.mock.timers.tick(60_000);
  assert.equal(calls.openedSockets.length, 3);
  stopCa();
  const stopRetry = attachAndroidExecutor(create(), 'pairing', 'Phone');
  emit('onSocketClose', { socketId: calls.openedSockets[3].socketId, code: 1006 });
  stopRetry();
  t.mock.timers.tick(60_000);
  assert.equal(calls.openedSockets.length, 4);
});
