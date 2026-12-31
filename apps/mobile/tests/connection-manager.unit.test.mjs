import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { formatHubPairingUri } from '@hi-harness/secure-transport/client';
import { createTestHost } from '../../../tests/support/transport-fixture.mjs';
import { installTestStorage } from './connection-fixtures.mjs';
import { cameraZoom, dragZoom, reticleSize } from '../dist/features/connection/scan-controls.js';

test('Portrait framing uses available space and clamps camera zoom', () => {
  for (const [w, h] of [
    [300, 278],
    [355, 390],
    [370, 552],
    [410, 680],
  ]) {
    const size = reticleSize(w, h);
    assert.ok(size > 224 && size < w && size < h);
  }
  assert.equal(reticleSize(0, 0), 0);
  assert.equal(cameraZoom(-1), 0);
  assert.equal(cameraZoom(1.3), 1);
  assert.equal(cameraZoom(0.16), 0.16);
  assert.equal(cameraZoom(NaN), 0);
  assert.equal(dragZoom(0.3, 9, 400), 0.3);
  assert.equal(dragZoom(0.3, -10, 400), 0.3);
  assert.equal(dragZoom(0, -110, 400), 0.25);
  assert.equal(dragZoom(0.25, 110, 400), 0);
  assert.equal(dragZoom(0.9, -510, 400), 1);
  assert.equal(dragZoom(0.1, 510, 400), 0);
  assert.equal(dragZoom(0.3, -50, 0), 0.3);
});

test('Mobile connection lifecycle, saved logins and device metadata', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  installTestStorage(t, db);
  const calls = [],
    cancelled = [];
  let respond = () => Promise.reject(new Error('unreachable'));
  const native = {
    request(req) {
      calls.push(req);
      return respond(req);
    },
    cancelRequest(id) {
      cancelled.push(id);
    },
    clearTrustSessions() {},
  };
  let network, lifecycle;
  globalThis.mobileTestNative = {
    native,
    net: {
      addEventListener(fn) {
        network = fn;
        return () => {
          network = null;
        };
      },
    },
    app: {
      currentState: 'active',
      addEventListener(_event, fn) {
        lifecycle = fn;
        return {
          remove() {
            lifecycle = null;
          },
        };
      },
    },
  };
  const mocks = {
    expo: 'export const requireNativeModule=()=>globalThis.mobileTestNative.native',
    'expo-device': "export const modelName = 'iPhone 16 Pro'",
    'expo-file-system': 'export class File {}',
    'react-native': "export const AppState=globalThis.mobileTestNative.app,Platform={OS:'ios'}",
    '@react-native-community/netinfo': 'export default globalThis.mobileTestNative.net',
  };
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      return Object.hasOwn(mocks, id)
        ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mocks[id]) }
        : next(id, ctx);
    },
  });
  // Mount the real provider without rendering DOM or requiring a native bridge.
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { HTMLIFrameElement: class {}, document: {} };
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    delete globalThis.mobileTestNative;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { ConnectionProvider, useConnection } = await import(
    '../dist/session/connection-manager.js'
  );
  const { upsertSavedProfile, loginId, getActiveSavedProfile } = await import(
    '../dist/storage/profiles.js'
  );
  const { saveDeviceToken, loadDeviceToken } = await import('../dist/storage/credentials.js');
  const saved = {
    profileId: 'local::a',
    runtimeId: 'local',
    hostName: 'Office Mac',
    endpoint: 'https://office.example',
    accountId: 'a',
    accountName: 'User',
    accountEmail: 'user@example.test',
    deviceId: 'phone',
    deviceName: 'Phone',
    trustMode: 'ca',
    lastConnectedAt: new Date().toISOString(),
    isActive: true,
  };
  upsertSavedProfile(saved);
  await saveDeviceToken(saved.profileId, 'fixture');
  let state;
  function Probe() {
    state = useConnection();
    return null;
  }
  const render = () =>
    act(async () => root.render(createElement(ConnectionProvider, null, createElement(Probe))));
  const back = () => act(async () => state.cancelConnecting());
  const reconnect = () =>
    act(async () => {
      network({ isConnected: false });
      lifecycle('background');
      network({ isConnected: true });
      lifecycle('active');
    });
  async function staysOnLogin() {
    const count = calls.length;
    await reconnect();
    await act(async () => state.retryLastConnection());
    assert.equal(calls.length, count);
    assert.equal(state.phase, 'unauthenticated');
    assert.equal(state.failure, null);
    assert.equal(state.session, null);
    assert.equal(state.isOfflineBrowsing, false);
    assert.equal(state.canRetry, false);
    assert.equal(getActiveSavedProfile(), null);
    assert.equal(state.profiles.length, 1);
    assert.equal(await loadDeviceToken(saved.profileId), 'fixture');
  }
  await render();
  assert.equal(state.phase, 'failed');
  assert.equal(state.failure.kind, 'network');
  for (let i = 0; i < 3; i++) {
    await act(async () => state.retryLastConnection());
    assert.equal(state.phase, 'failed');
  }
  await back();
  await staysOnLogin();
  await act(async () => root.render(null));
  await render();
  await staysOnLogin();

  const manual = { baseUrl: saved.endpoint, username: saved.accountEmail, password: 'test-only' };
  await act(async () => state.loginManually(manual));
  assert.equal(state.phase, 'failed');
  await back();
  await staysOnLogin();
  for (const [code, issuer] of [
    ['tls_untrusted_issuer', true],
    ['tls_verification_failed', false],
  ]) {
    respond = () => Promise.reject(Object.assign(new Error('TLS failure'), { code }));
    await act(async () => state.loginManually(manual));
    assert.equal(state.failure.kind, 'tls');
    assert.equal(!!state.failure.untrustedIssuer, issuer);
    await back();
  }

  const pending = Promise.withResolvers();
  respond = () => pending.promise;
  let result;
  await act(async () => {
    result = state.loginManually(manual);
  });
  assert.equal(state.phase, 'connecting');
  const last = calls.at(-1);
  assert.equal(JSON.parse(last.bodyText).deviceName, 'iPhone 16 Pro');
  await back();
  assert.ok(cancelled.includes(last.requestId));
  const ok = (body) => ({ status: 200, headers: {}, bodyText: JSON.stringify(body) });
  await act(async () => {
    pending.resolve(
      ok({
        runtimeId: 'local',
        account: { accountId: 'a' },
        device: { deviceId: 'phone' },
        token: 'stale',
      }),
    );
    assert.equal(await result, false);
  });
  await staysOnLogin();

  const slow = Promise.withResolvers();
  respond = () => slow.promise;
  await act(async () => {
    result = state.switchProfile(loginId(saved));
  });
  const requests = calls.slice(-3);
  await back();
  for (const { requestId } of requests) assert.ok(cancelled.includes(requestId));
  await act(async () => {
    slow.reject(new Error('late error'));
    await result;
  });
  await staysOnLogin();
  await act(async () => state.pairWithUri('hhpair://v1?d=e30'));
  assert.equal(state.failure.kind, 'pairing');
  assert.equal(state.canRetry, false);
  await back();
  await staysOnLogin();

  const ticket = (exp) =>
    'hhpair://v1?d=' +
    Buffer.from(
      JSON.stringify({
        v: 1,
        rid: 'local',
        name: 'Office Mac',
        code: 'fixture-code-' + exp,
        trustMode: 'ca',
        eps: [saved.endpoint],
        exp,
      }),
    ).toString('base64url');
  const beforePair = calls.length;
  await act(async () => state.pairWithUri(ticket(1)));
  assert.equal(state.failure.kind, 'pairing');
  assert.equal(calls.length, beforePair);
  await back();
  respond = () => ({
    status: 410,
    headers: {},
    bodyText: JSON.stringify({ error: { code: 'pairing_expired' } }),
  });
  const rejected = ticket(Math.ceil(Date.now() / 1000) + 90);
  await act(async () => state.pairWithUri(rejected));
  assert.equal(JSON.parse(calls.at(-1).bodyText).deviceName, 'iPhone 16 Pro');
  assert.equal(state.failure.kind, 'pairing');
  assert.equal(state.canRetry, false);
  await reconnect();
  await back();
  await act(async () => state.pairWithUri(rejected));
  assert.equal(calls.length, beforePair + 1);
  await back();
  await staysOnLogin();

  respond = () => Promise.reject(new Error('offline'));
  await act(async () => state.switchProfile(loginId(saved)));
  await act(async () => state.enterOfflineMode());
  assert.equal(state.isOfflineBrowsing, true);
  respond = ({ url }) =>
    ok(
      url.endsWith('/agents')
        ? { items: [{ agentId: 'a' }] }
        : { runtimeId: 'local', account: { accountId: 'a' }, accountId: 'a' },
    );
  let registration;
  const cleared = [];
  globalThis.expo = {
    modules: {
      HhPush: {
        async permission() {
          return 'allowed';
        },
        addListener(_name, fn) {
          registration = fn;
          return {
            remove() {
              registration = undefined;
            },
          };
        },
        async register() {
          registration({ token: '01'.repeat(32), fingerprint: 'a'.repeat(64) });
        },
        async clearDelivered(id) {
          cleared.push(id);
        },
      },
    },
  };
  t.after(() => delete globalThis.expo);
  await reconnect();
  assert.equal(state.phase, 'connected');
  // A standalone TLS login has no verified host signing key.
  assert.equal(state.iosPush, null);
  const connected = respond;
  assert.equal(await loadDeviceToken(saved.profileId), 'fixture');
  const count = calls.length;
  await reconnect();
  assert.equal(state.phase, 'connected');
  assert.ok(calls.slice(count).some((req) => req.url.endsWith('/auth/session')));
  assert.ok(!calls.slice(count).some((req) => req.url.endsWith('/devices/push')));
  await act(async () => state.signOut());
  assert.deepEqual(cleared, ['phone']);
  assert.equal(state.iosPush, null);
  assert.equal(registration, undefined);
  delete globalThis.expo;
  respond = connected;
  assert.ok(calls.at(-1).url.endsWith('/auth/logout'));
  assert.equal(state.phase, 'unauthenticated');
  assert.equal(await loadDeviceToken(saved.profileId), null);
  assert.equal(state.profiles.length, 1);
  await act(async () => state.switchProfile(loginId(saved)));
  assert.equal(state.phase, 'expired');
  await back();
  await reconnect();
  assert.equal(state.phase, 'unauthenticated');
  const afterLogout = calls.length;
  await act(async () => state.removeProfile(loginId(saved)));
  assert.equal(state.profiles.length, 0);
  assert.equal(calls.length, afterLogout);

  const { commitLogin } = await import('../dist/storage/logins.js');
  const hub = {
    ...saved,
    transportKind: 'hub',
    deviceId: 'hub-grant',
    keyId: 'hub-key',
    hostId: 'host',
    hostSignPublic: 'sign',
    hostDhPublic: 'dh',
    activeAgentId: 'second',
  };
  await commitLogin(hub, { id: hub.keyId }, () => true, false);
  respond = ({ url }) =>
    ok(
      url.endsWith('/agents')
        ? { items: [{ agentId: 'first' }, { agentId: 'second' }] }
        : {
            runtimeId: 'local',
            account: { accountId: 'a', username: 'a' },
            accountId: 'a',
            device: { deviceId: 'phone', deviceName: 'Phone' },
            token: 'fixture',
          },
    );
  await act(async () => {
    await state.loginManually(manual);
  });
  assert.equal(state.session.agentId, 'second');
  assert.deepEqual(
    state.profiles.map((p) => p.activeAgentId),
    ['second', 'second'],
  );

  // A transient Keychain read failure must not clear the active sibling's data.
  db.prepare('INSERT INTO scoped_drafts VALUES(?,?,?,?)').run(
    'local::a::second',
    'main',
    'draft',
    'now',
  );
  const keys = globalThis.mobileTestKeys;
  const unavailable = () => {
    throw new Error('storage unavailable');
  };
  keys.get = unavailable;
  await act(async () => state.removeProfile(loginId(hub)));
  delete keys.get;
  assert.equal(state.profiles.length, 1);
  assert.equal(await loadDeviceToken(saved.profileId), 'fixture');
  assert.equal(db.prepare('SELECT draft_text FROM scoped_drafts').get().draft_text, 'draft');
  assert.ok(state.appState.isEpochCurrent(state.session.epoch));

  keys.delete = unavailable;
  await act(async () => {
    await assert.rejects(state.signOut(), /storage unavailable/);
  });
  delete keys.delete;
  assert.equal(state.phase, 'unauthenticated');
  assert.equal(state.session, null);
  assert.equal(getActiveSavedProfile(), null);
  await act(async () => state.removeProfile(loginId(saved)));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM scoped_drafts').get().n, 0);

  await t.test(
    'iOS reports its model at pairing and upgrades a generic saved login once',
    async (t) => {
      const updates = [];
      const host = await createTestHost({
        async dispatchRpc({ raw, path, body }) {
          if (raw)
            return {
              status: 200,
              headers: {},
              bodyText: JSON.stringify({ accountId: 'a', items: [] }),
            };
          if (path === '/v1/client/device-profile') {
            updates.push(body);
            return { ok: true };
          }
          return { runtimeId: 'local', account: { accountId: 'a' }, device: { deviceId: 'grant' } };
        },
      });
      t.after(() => host.closeAll());
      t.mock.method(globalThis, 'fetch', async (_, init) => {
        const { status, body } = await host.handleRpcEnvelope(JSON.parse(init.body).envelope);
        return Response.json({ envelope: body }, { status });
      });
      const uri = formatHubPairingUri(host.createPairInvite({ relayUrl: 'https://relay.example' }));
      await act(async () => state.pairWithUri(uri));
      assert.equal(state.phase, 'connected');
      const profile = getActiveSavedProfile();
      assert.equal(host.registered(profile.keyId).deviceModel, 'iPhone 16 Pro');
      assert.equal(updates.length, 0);

      upsertSavedProfile({ ...profile, deviceName: 'iPhone' });
      const restore = () => act(async () => state.switchProfile(loginId(profile)));
      await restore();
      await t.waitFor(() => assert.equal(getActiveSavedProfile()?.deviceName, 'iPhone 16 Pro'));
      await restore();
      assert.equal(state.phase, 'connected');
      assert.deepEqual(updates, [{ deviceName: 'iPhone 16 Pro', deviceModel: 'iPhone 16 Pro' }]);
    },
  );
});
