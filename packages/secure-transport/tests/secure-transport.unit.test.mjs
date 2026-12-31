import { createTestHost } from '../../../tests/support/transport-fixture.mjs';
import test from 'node:test';
import * as crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import {
  connectHostToHub,
  createSecureTransport,
  generateIdentity,
  pairDevice,
  formatHubPairingUri,
  parseMobilePairingUri,
  parseHubPairingUri,
  createHubRelayChannel,
  createAutoChannel,
  ReplayWindow,
  setCryptoProvider,
  isPairingLink,
} from '../dist/index.js';

function issued() {
  return {
    pairingCode: crypto.randomBytes(24).toString('base64url'),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
}
async function setup(now = Date.now, authority, openExecutor) {
  const frames = [];
  const host = await createTestHost({
    now,
    authority,
    async dispatchRpc({ body, bodyBase64, raw }) {
      return raw ? { status: 200, headers: {}, bodyBase64 } : body;
    },
    openUpstreamSync(request) {
      if (request.executor) return openExecutor(request);
      const { cursor, onEvent } = request;
      onEvent({ type: 'caught_up', cursor });
      return { close() {} };
    },
  });
  const channel = {
    kind: 'memory',
    async exchange(frame) {
      frames.push(frame);
      const { status, body } = await host.handleRpcEnvelope(frame);
      if (status !== 200) throw Object.assign(new Error(body.error), { status, code: body.error });
      return body;
    },
    openStream(handlers) {
      const stream = host.attachSyncStream({ send: handlers.onFrame, close: handlers.onClose });
      queueMicrotask(handlers.onOpen);
      return {
        send(frame) {
          frames.push(frame);
          return stream.onFrame(frame);
        },
        close: stream.close,
      };
    },
  };
  const invite = host.createPairInvite(
    { relayUrl: 'wss://relay.example', hostName: 'Laptop' },
    authority ? issued() : undefined,
  );
  return {
    host,
    invite,
    frames,
    options: { ...invite, channel, deviceIdentity: await generateIdentity() },
  };
}
test('strict Hub URI, origin and expiry policy', async () => {
  const { invite } = await setup();
  const uri = formatHubPairingUri(invite);
  assert.deepEqual(parseHubPairingUri(uri), invite);
  for (const value of [uri + '&d=x', uri + '#x', uri.replace('v1', 'v2'), 'hhhub://v1?d=e30'])
    assert.throws(() => parseHubPairingUri(value));
  for (const update of [
    { v: 2 },
    { hostId: 'x' },
    { pairCode: '' },
    { hostName: '' },
    { hostSignPublic: 'bad' },
    { expiresAt: new Date(0).toISOString() },
    { token: 'secret' },
    ...[
      'http://example.org',
      'https://example.org/test',
      'https://user@test',
      'https://test?q',
      'ws://127.0.0.1',
      'file:///tmp',
    ].map((relayUrl) => ({ relayUrl })),
  ])
    assert.throws(() => formatHubPairingUri({ ...invite, ...update }));
  const dev = { allowInsecureLoopbackHttp: true };
  const local = formatHubPairingUri({ ...invite, relayUrl: 'http://127.0.0.1:8000' }, dev);
  assert.throws(() => parseHubPairingUri(local));
  assert.equal(parseHubPairingUri(local, dev).hostId, invite.hostId);
  assert.throws(() => formatHubPairingUri({ ...invite, relayUrl: 'http://external.example' }, dev));
});
test('Web QR fragments follow the same ticket and relay rules as hhpair URIs', async () => {
  const { invite } = await setup();
  const data = formatHubPairingUri(invite).split('?d=')[1];
  for (const base of ['https://example.org/mobile/#/pair?d=', 'https://example.org/#/pair?d=']) {
    const url = base + data;
    assert.ok(isPairingLink(url));
    assert.deepEqual(parseHubPairingUri(url), invite);
    for (const bad of [
      url.replace('https:', 'http:'),
      url.replace('//', '//user@'),
      url + '&d=extra',
      url.replace('#', '?'),
      base + 'e30',
    ])
      assert.throws(() => parseHubPairingUri(bad));
  }
  const local = formatHubPairingUri(
    { ...invite, relayUrl: 'http://localhost' },
    { allowInsecureLoopbackHttp: true },
  );
  assert.throws(
    () => parseHubPairingUri(local.replace('hhpair://v1?', 'https://app.example/#/pair?')),
    /insecure_relay_origin/,
  );
});

test('Direct E2EE pairing URIs, optional SPKI pin, Web QR fragments and unwrapped direct channel', async () => {
  const { host } = await setup();
  const pin = 'A'.repeat(43);
  const caInvite = host.createPairInvite({
    directUrl: 'https://host.example.com:8443',
    hostName: 'Home Server',
  });
  const pinInvite = host.createPairInvite({
    directUrl: 'https://192.168.1.20:7444',
    tlsFingerprintSha256: pin,
    hostName: 'Home Server',
  });
  const caUri = formatHubPairingUri(caInvite);
  const pinUri = formatHubPairingUri(pinInvite);
  assert.ok(caUri.startsWith('hhpair://v1?d='));
  assert.ok(isPairingLink(caUri));
  assert.deepEqual(parseHubPairingUri(caUri), caInvite);
  assert.deepEqual(parseHubPairingUri(pinUri), pinInvite);
  assert.deepEqual(parseMobilePairingUri(caUri), caInvite);

  const webDirect = 'https://web.example.com/#/pair?d=' + pinUri.slice('hhpair://v1?d='.length);
  assert.ok(isPairingLink(webDirect));
  assert.deepEqual(parseHubPairingUri(webDirect), pinInvite);

  // Scheme and field validation
  assert.throws(() => parseHubPairingUri(caUri.replace('hhpair://', 'hhhub://')));
  assert.throws(() => formatHubPairingUri({ ...caInvite, directUrl: 'http://host.example.com' }));
  assert.throws(() => formatHubPairingUri({ ...caInvite, directUrl: 'wss://host.example.com' }));
  assert.throws(() => formatHubPairingUri({ ...caInvite, tlsFingerprintSha256: 'too-short' }));
  assert.throws(() =>
    formatHubPairingUri({
      ...host.createPairInvite({ relayUrl: 'https://relay.example', hostName: 'H' }),
      tlsFingerprintSha256: pin,
    }),
  );

  // Direct channel uses unwrapped /v1/e2ee/rpc and /v1/e2ee/stream
  let wsUrl = '';
  let sent = '';
  const channel = createHubRelayChannel({
    directUrl: 'https://host.example.com:8443',
    hostId: caInvite.hostId,
    deviceId: 'dev1',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://host.example.com:8443/v1/e2ee/rpc');
      assert.deepEqual(JSON.parse(String(init?.body)), { type: 'pair_req' });
      return Response.json({ type: 'pair_ack' });
    },
    WebSocketImpl: class {
      readyState = 1;
      constructor(url) {
        wsUrl = url;
      }
      send(data) {
        sent = data;
      }
      close() {}
    },
  });
  assert.equal(channel.kind, 'direct');
  assert.deepEqual(await channel.exchange({ type: 'pair_req' }), { type: 'pair_ack' });
  const stream = channel.openStream({ onOpen() {}, onClose() {}, onFrame() {}, onError() {} });
  stream.send({ type: 'client_hello' });
  assert.equal(wsUrl, 'wss://host.example.com:8443/v1/e2ee/stream');
  assert.deepEqual(JSON.parse(sent), { type: 'client_hello' });
  stream.close();
});

function rawProvider() {
  const decode = (value) => Buffer.from(value, 'base64url');
  const encode = (bytes) => Buffer.from(bytes).toString('base64url');
  const privateKeys = new Map();
  function generate(type) {
    const { privateKey } = crypto.generateKeyPairSync(type);
    const { x, d } = privateKey.export({ format: 'jwk' });
    privateKeys.set(d, privateKey);
    return { publicKeyBase64Url: x, privateKeyBase64Url: d };
  }
  const pub = (crv, x) => crypto.createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv, x } });
  return {
    randomBytes: (length) => encode(crypto.randomBytes(length)),
    sha256: async (data) => crypto.createHash('sha256').update(decode(data)).digest('base64url'),
    generateEd25519KeyPair: async () => generate('ed25519'),
    generateX25519KeyPair: async () => generate('x25519'),
    ed25519Sign: async (seed, data) =>
      encode(crypto.sign(null, decode(data), privateKeys.get(seed))),
    ed25519Verify: async (key, data, signature) =>
      crypto.verify(null, decode(data), pub('Ed25519', key), decode(signature)),
    x25519DeriveSharedSecret: async (key, peer) =>
      encode(
        crypto.diffieHellman({ privateKey: privateKeys.get(key), publicKey: pub('X25519', peer) }),
      ),
    hkdfSha256: async (ikm, salt, info, length) =>
      encode(crypto.hkdfSync('sha256', decode(ikm), decode(salt), decode(info), length)),
    async aesGcmEncrypt(key, iv, plaintext, aad) {
      const cipher = crypto.createCipheriv('aes-256-gcm', decode(key), decode(iv));
      cipher.setAAD(decode(aad));
      return encode(
        Buffer.concat([cipher.update(decode(plaintext)), cipher.final(), cipher.getAuthTag()]),
      );
    },
    async aesGcmDecrypt(key, iv, ciphertext, aad) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', decode(key), decode(iv));
      const data = decode(ciphertext);
      cipher.setAAD(decode(aad));
      cipher.setAuthTag(data.subarray(-16));
      return encode(Buffer.concat([cipher.update(data.subarray(0, -16)), cipher.final()]));
    },
  };
}

test('raw-key device pairs, handshakes and exchanges authenticated RPC with a WebCrypto host', async (t) => {
  const { options } = await setup();
  // Like an Expo JSI host object, this proxy reports even missing properties as present.
  const raw = new Proxy(rawProvider(), { has: () => true });
  const web = globalThis.crypto;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  t.after(() => {
    setCryptoProvider(undefined);
    Object.defineProperty(globalThis, 'crypto', descriptor);
    globalThis.Buffer = Buffer;
  });
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
  globalThis.Buffer = undefined;
  setCryptoProvider(raw);
  const deviceIdentity = await generateIdentity();
  const clientOptions = {
    ...options,
    deviceIdentity,
    channel: {
      ...options.channel,
      async exchange(frame) {
        setCryptoProvider(web);
        try {
          return await options.channel.exchange(frame);
        } finally {
          setCryptoProvider(raw);
        }
      },
    },
  };
  await pairDevice(clientOptions);
  const client = await createSecureTransport(clientOptions);
  t.after(() => client.close());
  const message = { text: 'Encrypted 🔑 设备' };
  assert.deepEqual(await client.chat.request('/v1/chat', 'POST', message), message);
  setCryptoProvider(web);
  const restored = await createSecureTransport({ ...options, deviceIdentity });
  t.after(() => restored.close());
  assert.equal(restored.deviceId, deviceIdentity.id);
});
test(
  'one-time pairing, signed handshake, replay, rekey, binary and sync revocation',
  { timeout: 5000 },
  async (t) => {
    const { options, host, frames } = await setup();
    await pairDevice(options);
    await assert.rejects(pairDevice(options), /expired_pair_code/);
    await assert.rejects(
      createSecureTransport({ ...options, hostSignPublic: (await generateIdentity()).signPublic }),
      /invalid_host_signature/,
    );
    const client = await createSecureTransport({
      ...options,
      channel: createAutoChannel([
        {
          kind: 'offline',
          exchange: async () => {
            throw new Error('offline');
          },
        },
        options.channel,
      ]),
    });
    t.after(() => client.close());
    assert.deepEqual(await client.chat.request('/v1/chat', 'POST', { text: 'message' }), {
      text: 'message',
    });
    const captured = frames.at(-1);
    assert.equal((await host.handleRpcEnvelope({ ...captured, seq: 1000 })).status, 400);
    assert.equal((await host.handleRpcEnvelope(captured)).body.error, 'replay_detected');
    assert.equal(
      (
        await client.requestRaw({
          path: '/v1/chat/attachments',
          method: 'POST',
          bodyBase64: 'AP8=',
        })
      ).bodyBase64,
      'AP8=',
    );
    const previous = client.sessionId;
    await client.rekey();
    assert.notEqual(client.sessionId, previous);
    const ready = Promise.withResolvers(),
      closed = Promise.withResolvers();
    client.sync('cursor', { message: ready.resolve, error: ready.reject, close: closed.resolve });
    assert.deepEqual(await ready.promise, { type: 'caught_up', cursor: 'cursor' });
    assert.equal(host.isOnline(client.deviceId), true);
    await host.revokeDevice(client.deviceId);
    await closed.promise;
    await assert.rejects(client.chat.request('/v1/me'), /untrusted_device/);
  },
);
test(
  'paired executor returns a large observation within the encrypted socket limit',
  { timeout: 5000 },
  async (t) => {
    const reply = Promise.withResolvers();
    const id = crypto.randomUUID();
    const device = { adapter: 'hi-cua', platform: 'android', name: '测试手机' };
    const result = { ok: true, tree: '订单金额📱'.repeat(2200), image: 'A'.repeat(24000) };
    const { options, frames } = await setup(
      Date.now,
      undefined,
      ({ agentId, executor, onEvent }) => {
        onEvent({ version: 1, type: 'ready' });
        onEvent({ version: 1, id, action: { type: 'observe' } });
        return { send: (message) => reply.resolve({ agentId, executor, message }), close() {} };
      },
    );
    await pairDevice(options);
    const client = await createSecureTransport(options);
    t.after(() => client.close());
    client.forAgent('main').openExecutor({
      ...device,
      async onRequest(action) {
        assert.equal(action.type, 'observe');
        return result;
      },
      onClose: () => reply.reject(new Error('executor disconnected')),
    });
    const { agentId, executor, message } = await reply.promise;
    assert.equal(agentId, 'main');
    assert.deepEqual(executor, device);
    assert.deepEqual(JSON.parse(message), { version: 1, id, result });
    const stream = frames.filter((frame) => frame.type === 'sync_frame');
    assert.ok(stream.length > 2);
    for (const frame of stream) assert.ok(Buffer.byteLength(JSON.stringify(frame)) <= 16384);
  },
);
test('expired codes and host failure blacklist', async () => {
  let now = Date.now();
  const { host, options } = await setup(() => now);
  now += 180000;
  await assert.rejects(pairDevice(options), /expired_pair_code/);
  for (let i = 0; i < 3; i++) await host.handleRpcEnvelope({ type: 'pair_req' }, 'ip');
  assert.equal((await host.handleRpcEnvelope({}, 'ip')).status, 429);
  assert.equal(host.blockedList().length, 1);
  now += 3600001;
  assert.equal(host.blockedList().length, 0);
  const window = new ReplayWindow(3);
  assert.deepEqual(
    [4, 2, 3, 2, 1, 0].map((seq) => window.accept(seq)),
    [true, true, true, false, false, false],
  );
});

test('connector handles connect timeout, bounded backoff, heartbeat and a sleep jump', (t) => {
  const sockets = [];
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  class FakeSocket {
    readyState = 0;
    pings = 0;
    constructor() {
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen();
    }
    send(text) {
      if (JSON.parse(text).kind === 'ping') this.pings++;
    }
    close() {
      this.readyState = 3;
      this.onclose();
    }
  }
  const agent = connectHostToHub({
    relayUrl: 'https://relay.example',
    secureHost: { hostId: 'host' },
    WebSocketImpl: FakeSocket,
    reconnectDelayMs: 100,
    maxReconnectDelayMs: 150,
  });
  const tick = (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  tick(10000);
  assert.equal(sockets[0].readyState, 3);
  tick(100);
  assert.equal(sockets.length, 2);
  tick(10000);
  tick(149);
  assert.equal(sockets.length, 2);
  tick(1);
  assert.equal(sockets.length, 3);
  const live = sockets[2];
  live.open();
  for (let i = 0; i < 3; i++) tick(5000);
  assert.equal(live.pings, 1);
  live.onmessage({ data: JSON.stringify({ kind: 'pong' }) });
  now += 60000;
  tick(5000);
  assert.equal(live.pings, 2);
  tick(3000);
  assert.equal(live.readyState, 3);
  agent.close();
  tick(30000);
  assert.equal(sockets.length, 3);
});

test('pairing encrypts and normalizes the submitted device metadata', async (t) => {
  const { options, host, frames } = await setup();
  t.after(() => host.closeAll());
  await pairDevice({ ...options, deviceName: ' Phone\n ', deviceModel: 'iPhone Safari' });
  const device = host.registered(options.deviceIdentity.id);
  assert.equal(device.deviceName, 'Phone');
  assert.equal(device.deviceModel, 'iPhone Safari');
  for (const value of ['Phone', 'iPhone Safari', options.pairCode, options.hostName])
    assert.ok(!JSON.stringify(frames).includes(value));
});

test('managed host rejects failed enrollment and gates existing sessions, profile and new handshakes', async (t) => {
  let allowed = false;
  let unavailable = false;
  let registered;
  const authority = {
    getDevice: (id) => (registered?.deviceId === id ? registered : undefined),
    async pair(code, device) {
      if (!allowed) throw new Error('storage unavailable');
      registered = device;
      return true;
    },
    async authorize() {
      if (unavailable)
        throw Object.assign(new Error('device_session_unavailable'), { status: 503 });
      if (!allowed) throw Object.assign(new Error('revoked'), { status: 401 });
    },
  };
  const { host, options } = await setup(Date.now, authority);
  t.after(() => host.closeAll());
  await assert.rejects(pairDevice(options));
  assert.equal(registered, undefined);
  allowed = true;
  assert.throws(() => host.createPairInvite({}), /identity_pairing_required/);
  await pairDevice({ ...options, ...host.createPairInvite({}, issued()) });
  const client = await createSecureTransport(options);
  t.after(() => client.close());
  await client.chat.request('/v1/me');
  host.disconnectDevice(options.deviceIdentity.id);
  unavailable = true;
  await assert.rejects(client.chat.request('/v1/me'), {
    status: 503,
    code: 'device_session_unavailable',
  });
  unavailable = false;
  await client.chat.request('/v1/me');
  allowed = false;
  await assert.rejects(
    client.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'forbidden' }),
  );
  await assert.rejects(createSecureTransport(options), { status: 401, code: 'handshake_failed' });
  assert.equal(registered.deviceName, 'Unknown Device');
});

test('replacing a key registration invalidates its old session even with identical public keys', async (t) => {
  const { host, options } = await setup();
  t.after(() => host.closeAll());
  await pairDevice(options);
  const first = await createSecureTransport(options);
  t.after(() => first.close());
  const previous = first.sessionId;
  const frames = [];
  const original = options.channel.exchange;
  options.channel.exchange = async (frame) => {
    frames.push(frame);
    return original(frame);
  };
  await pairDevice({ ...options, ...host.createPairInvite({}) });
  await assert.rejects(
    first.chat.request('/v1/client/device-profile', 'POST', {}),
    /session_unknown/,
  );
  assert.equal(frames.at(-1).sessionId, previous);
  await first.chat.request('/v1/me');
  assert.notEqual(first.sessionId, previous);
});

test('hhpair distinguishes Phase 1, Hub and Direct without a fallback parser', async () => {
  const { invite, host } = await setup();
  const direct = host.createPairInvite({ directUrl: 'https://direct.example' });
  assert.throws(
    () => createHubRelayChannel({ ...direct, relayUrl: invite.relayUrl }),
    /invalid_direct_origin/,
  );
  const tls = {
    v: 1,
    rid: 'runtime',
    name: 'Mac',
    code: 'one-use',
    trustMode: 'ca',
    eps: ['https://direct.example'],
    exp: Math.floor(Date.now() / 1000) + 60,
  };
  const encode = (value) =>
    'hhpair://v1?d=' + Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.equal(parseMobilePairingUri(encode(tls)).runtimeId, tls.rid);
  assert.deepEqual(parseMobilePairingUri(encode(invite)), invite);
  assert.deepEqual(parseMobilePairingUri(encode(direct)), direct);
  for (const value of [
    { ...invite, transport: undefined },
    { ...direct, transport: undefined },
    { ...direct, transport: 'hub' },
    { ...invite, transport: 'direct-e2ee' },
    { ...direct, relayUrl: invite.relayUrl },
    { ...invite, directUrl: direct.directUrl },
    { ...invite, expiresAt: undefined },
    { ...invite, ...tls },
    { ...tls, pairCode: 'other' },
    { ...tls, transport: 'other' },
    { ...tls, directUrl: direct.directUrl },
    { ...tls, fp: 'A'.repeat(43) },
  ])
    assert.throws(() => parseMobilePairingUri(encode(value)));
  for (const old of ['hhhub', 'hhdirect']) {
    const uri = encode(invite).replace('hhpair', old);
    assert.equal(isPairingLink(uri), false);
    assert.throws(() => parseMobilePairingUri(uri));
    assert.throws(() => parseHubPairingUri(uri));
  }
  for (const extra of ['&d=duplicate', '#fragment', '&trustMode=ca'])
    assert.throws(() => parseMobilePairingUri(encode(tls) + extra));
  assert.throws(() =>
    parseMobilePairingUri(encode(tls).replace('hhpair://v1?', 'https://app.example/#/pair?')),
  );
  host.closeAll();
});

test('route selection retries handshakes only and never resends an ambiguous operation', async () => {
  const received = [];
  const channel = createAutoChannel([
    {
      kind: 'offline',
      async exchange() {
        throw new Error('offline');
      },
    },
    {
      kind: 'backup',
      async exchange(frame) {
        received.push(frame.type);
        return frame;
      },
    },
  ]);
  for (const type of ['pair_req', 'rpc_req'])
    await assert.rejects(channel.exchange({ type }), /offline/);
  await channel.exchange({ type: 'client_hello' });
  assert.deepEqual(received, ['client_hello']);
});

test('the shared encrypted stream detects a lost pong and hands reconnect back to the SDK', async (t) => {
  const { host, options } = await setup();
  t.after(() => host.closeAll());
  await pairDevice(options);
  const open = options.channel.openStream;
  const ping = Promise.withResolvers();
  let sends = 0;
  options.channel.openStream = (handlers) => {
    const wire = open(handlers);
    return {
      close: wire.close,
      send: (frame) => {
        if (++sends <= 2) wire.send(frame);
        else ping.resolve();
      },
    };
  };
  const client = await createSecureTransport(options);
  t.after(() => client.close());
  t.mock.timers.enable({ apis: ['setInterval'] });
  const connected = Promise.withResolvers(),
    lost = Promise.withResolvers();
  client.chat.connect({
    onEvent: (e) => {
      if (e.type === 'caught_up') connected.resolve();
    },
    onState: (state) => {
      if (state === 'reconnecting') lost.resolve();
    },
  });
  await connected.promise;
  t.mock.timers.tick(15000);
  await ping.promise;
  assert.equal(sends, 3);
  t.mock.timers.tick(15000);
  await lost.promise;
});
