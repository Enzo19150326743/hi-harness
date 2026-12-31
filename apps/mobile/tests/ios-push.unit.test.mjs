import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { installTestStorage } from './connection-fixtures.mjs';

// The mobile profile store holds one database for the app process.
const db = new DatabaseSync(':memory:');
installTestStorage({ after }, db);
after(() => db.close());

test('APNs registration and tests follow only the opted-in grant and current token', async (t) => {
  const { createIosPush, forgetPush } = await import('../dist/session/ios-push.js');
  const profile = { profileId: 'runtime::a', deviceId: 'phone' };
  const prompts = [],
    cleared = [],
    requests = [],
    errors = [];
  let permission = 'denied',
    listener,
    state;
  const native = {
    async permission(prompt) {
      prompts.push(prompt);
      return permission;
    },
    async register() {},
    addListener(name, callback) {
      assert.equal(name, 'registration');
      assert.equal(listener, undefined);
      listener = callback;
      return {
        remove() {
          listener = undefined;
        },
      };
    },
    async clearDelivered(id) {
      cleared.push(id);
    },
  };
  globalThis.expo = { modules: { HhPush: native } };
  t.after(() => delete globalThis.expo);
  const slow = Promise.withResolvers();
  const old = { token: '01'.repeat(32), fingerprint: 'a'.repeat(64) };
  const v2 = {
    appId: 'com.hiharness.mobile',
    installationId: '84fcac02-2df5-43ab-88cc-2771c9c88d82',
  };
  const next = { ...v2, token: '02'.repeat(32), fingerprint: 'b'.repeat(64) };
  let response = { accepted: true };
  let lastSignal;
  const gateway = {
    async request(method, path, body, signal) {
      assert.equal(signal.aborted, false);
      lastSignal = signal;
      requests.push([path, method, body]);
      if (body.token === old.token) return slow.promise;
      return body.token ? { ok: true } : response;
    },
  };
  const start = (p) =>
    createIosPush(
      native,
      p,
      gateway,
      () => true,
      (s) => (state = s),
      (e) => errors.push(e),
    );
  let push = start(profile);
  await push.register(false);
  assert.equal(state.phase, 'off');
  assert.deepEqual(prompts, []);
  await push.register(true);
  assert.equal(state.phase, 'denied');
  assert.equal(listener, undefined);
  permission = 'allowed';
  await push.register(false);
  assert.deepEqual(prompts, [true, false]);
  listener(old);
  await setImmediate();
  listener(next);
  listener(next);
  assert.equal(requests.length, 1);
  slow.resolve({ ok: true });
  await setImmediate();
  assert.deepEqual(state, { phase: 'ready', fingerprint: next.fingerprint });
  const bind = (token) => [
    '/v1/devices/push',
    'POST',
    token === next.token
      ? { ...v2, v: 2, provider: 'apns', token, kinds: ['speak', 'progress', 'todo'] }
      : { token },
  ];
  assert.deepEqual(requests, [bind(old.token), bind(next.token)]);
  push.sendTest();
  push.sendTest();
  await setImmediate();
  assert.deepEqual(requests.slice(2), [bind(next.token), ['/v1/devices/push/test', 'POST', {}]]);
  assert.equal(state.phase, 'accepted');
  response = { accepted: false };
  push.sendTest();
  await setImmediate();
  assert.equal(state.phase, 'sendFailed');
  assert.equal(errors.length, 1);

  const stale = listener;
  push.stop();
  assert.equal(lastSignal.aborted, true);
  assert.equal(listener, undefined);
  const before = requests.length;
  stale(old);
  await setImmediate();
  assert.equal(requests.length, before);
  push = start({ ...profile, deviceId: 'new-grant' });
  await push.register(false);
  assert.equal(state.phase, 'off');
  push.stop();
  push = start(profile);
  await push.register(false);
  listener({ failed: true });
  assert.equal(state.phase, 'registrationFailed');
  await push.register(true);
  listener(next);
  await setImmediate();
  push.sendTest();
  push.stop();
  forgetPush(profile);
  await setImmediate();
  assert.deepEqual(cleared, ['phone']);
  assert.equal(requests.length, before + 1);
  await start(profile).register(false);
  assert.equal(state.phase, 'off');
});

test('disabling notifications ignores delayed callbacks and retries removal after reconnect', async (t) => {
  const { createIosPush } = await import('../dist/session/ios-push.js');
  const profile = {
    profileId: 'runtime::a',
    deviceId: 'phone',
    hostId: 'host',
    hostSignPublic: 'mac',
    transportKind: 'hub',
  };
  const calls = [],
    cleared = [],
    failures = [];
  let state,
    listener,
    online = false;
  const native = {
    async permission() {
      return 'allowed';
    },
    async register() {},
    addListener(_event, fn) {
      listener = fn;
      return {
        remove() {
          listener = undefined;
        },
      };
    },
    async clearDelivered(device) {
      cleared.push(device);
    },
  };
  globalThis.expo = { modules: { HhPush: native } };
  t.after(() => delete globalThis.expo);
  const delayed = Promise.withResolvers();
  const gateway = {
    async request(method, path, body) {
      calls.push([method, path, body]);
      if (path === '/v1/devices/push') return delayed.promise;
      if (!online) throw Error('offline');
      return { ok: true };
    },
  };
  const start = () =>
    createIosPush(
      native,
      profile,
      gateway,
      () => true,
      (s) => (state = s.phase),
      (e) => failures.push(e),
    );
  const push = start();
  await push.register(true);
  const stale = listener;
  stale({ token: 'aabb', fingerprint: 'x' });
  await setImmediate();
  push.disable();
  assert.equal(listener, undefined);
  stale({ token: 'ccdd', fingerprint: 'y' });
  delayed.resolve({ ok: true });
  await setImmediate();
  assert.equal(state, 'disableFailed');
  assert.equal(failures.length, 1);
  assert.deepEqual(cleared, ['phone']);
  const removal = ['POST', '/v1/devices/push/disable', {}];
  assert.deepEqual(calls, [['POST', '/v1/devices/push', { token: 'aabb' }], removal]);
  push.stop();
  online = true;
  const restored = start();
  await restored.register(false);
  await setImmediate();
  assert.equal(state, 'off');
  assert.deepEqual(calls[2], removal);
  restored.sendTest();
  await restored.register(false);
  assert.equal(calls.length, 3);
  assert.equal(listener, undefined);
  await restored.register(true);
  assert.ok(listener);
  restored.stop();
});

test('registration retries failures only and does not poll or replay tests', async (t) => {
  const { createIosPush } = await import('../dist/session/ios-push.js');
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const profile = {
    profileId: 'retry',
    hostId: 'h',
    hostSignPublic: 'pub',
    deviceId: 'retry-ios',
    transportKind: 'hub',
  };
  let callback,
    online = true,
    fail = true;
  const calls = [],
    events = [],
    cleared = [];
  const native = {
    async permission() {
      return 'allowed';
    },
    async register() {
      callback({ token: 'aabb', fingerprint: 'test' });
    },
    addListener(_event, cb) {
      callback = cb;
      return {
        remove() {
          callback = undefined;
        },
      };
    },
    async clearDelivered(device) {
      cleared.push(device);
    },
  };
  const push = createIosPush(
    native,
    profile,
    {
      async request(_, path) {
        calls.push(path);
        if (path.endsWith('/disable')) return { ok: true };
        if (fail || path.endsWith('/test')) throw Error('unreachable');
        return { ok: true };
      },
    },
    () => true,
    (s) => events.push(s.phase),
    () => {},
    () => online,
  );
  async function tick(ms) {
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  await push.register(true);
  await setImmediate();
  assert.equal(events.at(-1), 'bindingFailed');
  fail = false;
  await tick(5000);
  assert.equal(events.at(-1), 'ready');
  await tick(3600_000);
  assert.equal(calls.length, 2);
  push.sendTest();
  await setImmediate();
  assert.equal(events.at(-1), 'sendFailed');
  await tick(3600_000);
  assert.equal(calls.filter((p) => p.endsWith('/test')).length, 1);
  assert.equal(calls.length, 4);
  online = false;
  fail = true;
  callback({ token: 'ccdd', fingerprint: 'new' });
  await setImmediate();
  await tick(3600_000);
  assert.equal(calls.length, 5);
  online = true;
  fail = false;
  push.retryIfNeeded();
  await setImmediate();
  assert.equal(events.at(-1), 'ready');
  assert.equal(calls.length, 6);
  fail = true;
  callback({ token: 'bbdd', fingerprint: 'rotate' });
  await setImmediate();
  push.disable();
  await setImmediate();
  await tick(3600_000);
  assert.equal(calls.length, 8);
  assert.equal(calls.at(-1), '/v1/devices/push/disable');
  assert.deepEqual(cleared, [profile.deviceId]);
  await push.register(true);
  await setImmediate();
  push.stop();
  await tick(3600_000);
  assert.equal(calls.length, 9);
});

test('paired iOS preferences default on, respect iOS authorization and persist explicit opt-outs', async () => {
  const { createIosPush } = await import('../dist/session/ios-push.js');
  const profile = {
    profileId: 'pair::owner',
    deviceId: 'p1',
    transportKind: 'direct-e2ee',
    hostId: 'host',
    hostSignPublic: 'host-key',
  };
  const req = [],
    permissions = [];
  let phase,
    receive,
    permission = 'unknown';
  const native = {
    async clearDelivered() {},

    async permission(prompt) {
      permissions.push(prompt);
      return permission;
    },
    async register() {
      receive({
        token: 'aacc',
        fingerprint: 'demo',
        installationId: '44788eb3-0ee2-4009-a466-ec819749c2a1',
        appId: 'com.hiharness.mobile',
      });
    },
    addListener(_event, fn) {
      receive = fn;
      return {
        remove() {
          receive = undefined;
        },
      };
    },
  };
  const start = (p = profile) =>
    createIosPush(
      native,
      p,
      {
        async request(_method, path, body) {
          req.push({ path, body });
          return { ok: true };
        },
      },
      () => true,
      (s) => {
        phase = s.phase;
      },
      assert.fail,
    );
  let push = start();
  await push.register(false);
  assert.equal(phase, 'needsPermission');
  assert.deepEqual(permissions, [false]);
  assert.equal(req.length, 0);
  assert.deepEqual(push.kinds(), ['speak', 'progress', 'todo']);
  permission = 'allowed';
  await push.register(true);
  await setImmediate();
  assert.equal(phase, 'ready');
  assert.deepEqual(req[0].body.kinds, push.kinds());
  assert.deepEqual(Object.keys(req[0].body).sort(), [
    'appId',
    'installationId',
    'kinds',
    'provider',
    'token',
    'v',
  ]);
  push.setKind('progress', false);
  await setImmediate();
  assert.deepEqual(req.at(-1).body.kinds, ['speak', 'todo']);
  push.stop();
  push = start();
  await push.register(false);
  await setImmediate();
  assert.deepEqual(req.at(-1).body.kinds, ['speak', 'todo']);
  permission = 'denied';
  await push.register(false);
  await setImmediate();
  assert.equal(phase, 'denied');
  assert.deepEqual(req.at(-1), { path: '/v1/devices/push/disable', body: {} });
  permission = 'allowed';
  await push.register(false);
  await setImmediate();
  assert.deepEqual(req.at(-1).body.kinds, ['speak', 'todo']);
  push.disable();
  await setImmediate();
  push.stop();
  const before = req.length;
  push = start();
  await push.register(false);
  push.retryIfNeeded();
  await setImmediate();
  assert.equal(phase, 'off');
  assert.equal(req.length, before);
  await push.register(true);
  await setImmediate();
  assert.deepEqual(req.at(-1).body.kinds, ['speak', 'todo']);
  push.stop();
  push = start({ ...profile, transportKind: 'hub', deviceId: 'p2' });
  await push.register(false);
  await setImmediate();
  assert.equal(phase, 'ready');
  assert.deepEqual(req.at(-1).body.kinds, ['speak', 'progress', 'todo']);
  push.stop();
});

test('taps wait for authorized lookup and cleanup removes only confirmed reads', async (t) => {
  const { watchPushInbox, syncDelivered } = await import('../dist/session/push-inbox.js');
  const reference = 'a'.repeat(64),
    other = 'b'.repeat(64);
  const notice = { kind: 'todo', id: 'selected' };
  const opened = [],
    cleared = [],
    errors = [];
  let pending = reference,
    notify,
    requests = 0;
  const native = {
    addListener(name, callback) {
      assert.equal(name, 'opened');
      notify = callback;
      return {
        remove() {
          notify = undefined;
        },
      };
    },
    async pendingOpen(id) {
      assert.equal(id, 'phone');
      return pending;
    },
    async finishOpen(id, item) {
      if (item !== pending) return false;
      pending = null;
      return true;
    },
    async delivered() {
      return [reference, other];
    },
    async clearRead(id, items) {
      cleared.push([id, items]);
    },
  };
  globalThis.expo = { modules: { HhPush: native } };
  t.after(() => delete globalThis.expo);
  const session = {
    profile: { deviceId: 'phone', hostId: 'host' },
    transport: {
      async request(path, method, body) {
        requests++;
        assert.equal(path, '/v1/devices/push/resolve');
        assert.equal(method, 'POST');
        assert.deepEqual(body, { ids: [reference, other] });
        if (requests === 1) throw Error('offline');
        return {
          items: [
            { reference, notice, read: false },
            { reference: other, notice: { kind: 'progress', id: 'another' }, read: true },
          ],
        };
      },
    },
  };
  const stop = watchPushInbox(
    session,
    (n) => opened.push(n),
    (e) => errors.push(e.message),
  );
  await setImmediate();
  assert.deepEqual(errors, ['offline']);
  assert.deepEqual(opened, []);
  assert.deepEqual(cleared, []);
  await notify();
  assert.deepEqual(opened, [notice]);
  assert.deepEqual(cleared, [['phone', [other]]]);
  syncDelivered(session);
  await setImmediate();
  assert.deepEqual(opened, [notice]);
  pending = reference;
  syncDelivered(session);
  stop();
  await setImmediate();
  assert.equal(pending, reference);
  assert.equal(notify, undefined);
  assert.deepEqual(opened, [notice]);
});
