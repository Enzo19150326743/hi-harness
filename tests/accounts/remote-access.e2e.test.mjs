import '../../scripts/dev/distribution.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { localPushService } from '../support/ios-push.mjs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { directChannel } from '../support/direct-channel.mjs';
import { desktopAccounts } from '../../apps/desktop/dev/accounts.mjs';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { startHubRelayServer } from '../../apps/hub/dist/index.js';
import { createChatClient, createDeviceClient } from '../../packages/client-sdk/dist/index.js';
import {
  pairEncryptedMobileDevice,
  createMobileEncryptedTransport,
} from '../../apps/mobile/dist/transport/encrypted-core.js';
import {
  createSecureTransport,
  createHubRelayChannel,
  parseHubPairingUri,
} from '../../packages/secure-transport/dist/index.js';

const secret = () => randomBytes(32).toString('hex');

const referenceIds = ['claude-code:claude-code', 'antigravity:antigravity', 'gemini:gemini'];

async function writeOwnerHistory(t, dir, app) {
  for (const key of ['CLAUDE_CONFIG_DIR', 'GEMINI_CLI_HOME']) {
    const previous = process.env[key];
    process.env[key] = dir;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  async function log(path, ...rows) {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  }
  await log('projects/example/history.jsonl', {
    type: 'user',
    message: { content: 'Owner question' },
  });
  await log(join(app, 'brain/history/.system_generated/logs/transcript_full.jsonl'), {
    type: 'USER_INPUT',
    source: 'USER_EXPLICIT',
    status: 'DONE',
    content: 'Owner question',
  });
  await log(
    '.gemini/tmp/work/chats/session-example.jsonl',
    { sessionId: 'history' },
    { type: 'user', id: 'u', content: 'Owner question' },
  );
}

async function fixture(t, direct, legacy = undefined, push = undefined) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-connectors-'));
  const originalCa = getCACertificates();
  const ca = push ? [...originalCa, push.caPem] : originalCa;
  if (push) setDefaultCACertificates(ca);
  let service,
    relay,
    proxy,
    base,
    cookie = '',
    revision;
  t.after(async () => {
    proxy?.close();
    await service?.stop();
    await relay?.close();
    setDefaultCACertificates(originalCa);
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const id = direct ? 'direct-lan-connector' : 'hub-connector';
  const extension = join(dir, 'obsolete.mjs');
  if (legacy) {
    const manifest = {
      id,
      name: 'Retired transport',
      description: 'Removed',
      kind: 'extension',
      version: legacy,
      contractVersion: 1,
      implementation: 'implemented',
      capabilities: ['http:register'],
    };
    await writeFile(
      extension,
      'export const obsolete={manifest:' +
        JSON.stringify(manifest) +
        ',create(){throw Error("Must never activate")}}',
    );
  }
  const catalog = join(dir, 'catalog.json'),
    plugins = [];
  for (const [module, key] of [
    [resolve('plugins/agent-definitions/local/dist/index.js'), 'localAgentDefinePlugin'],
    [resolve('plugins/storage/sqlite/dist/index.js'), 'sqliteStoragePlugin'],
    ...(legacy ? [[extension, 'obsolete']] : []),
  ]) {
    const { manifest } = (await import(module))[key];
    plugins.push({ module, export: key, manifest, grants: manifest.capabilities ?? [] });
  }

  await writeFile(catalog, JSON.stringify({ version: 1, plugins }));
  const host = secret();
  if (!direct) relay = await startHubRelayServer({ host: '127.0.0.1', port: 0 });
  // Register the same chat routes Mobile uses. Debug execution only serves the core conversation API.
  const runtimeConfigPath = join(dir, 'profiles.json');
  if (!legacy) await writeOwnerHistory(t, dir, direct ? 'antigravity-cli' : 'antigravity');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({
      profiles: [
        {
          profileId: 'claude-code',
          kind: 'claude-code',
          cwd: dir,
          command: process.execPath,
          commandArgs: [
            resolve('packages/harness-driver-claude-code/tests/fixtures/mock-claude.mjs'),
          ],
        },
        {
          profileId: 'antigravity',
          kind: 'antigravity',
          cwd: dir,
          commandArgs: ['--gemini-dir', dir],
        },
        {
          profileId: 'isolated',
          kind: 'antigravity',
          cwd: dir,
          commandArgs: ['--gemini-dir', dir, '--app-data-dir', 'empty'],
        },
        { profileId: 'gemini', kind: 'gemini', cwd: dir },
      ],
    }),
  );
  const config = readConfig(push?.env ?? {}, {
    version: 1,
    logLevel: 'silent',
    gateway: {
      host: '127.0.0.1',
      port: 0,
      syncIntervalMs: 80,
      ...(!direct
        ? {
            hubAccess: {
              relayUrl: relay.url,
              relayToken: relay.hostToken,
              allowInsecureLoopbackHttp: true,
            },
          }
        : {}),
    },
    storage: { dataRoot: dir },
    accounts: [
      {
        tenantId: direct ? 'desktop-test' : 'local',
        accountId: 'local-user',
        token: host,
        manageHarnesses: true,
      },
    ],
    agent: { config: { workspaceRoot: join(dir, 'agents') } },
    pluginCatalog: catalog,
    runtimeConfigPath,
    ...(legacy ? { pluginDefaults: { [id]: { enabled: true } } } : {}),
  });
  async function start() {
    proxy?.close();
    await service?.stop();
    service = await startRuntimeService(config, {
      discoverLocalIps: () => [],
    });
    const desktop = desktopAccounts({ url: service.url, token: host }, dir, {
      ownsManagementTarget: true,
      persistentGateway: true,
    });
    const handle = desktop.handler(
      () => base,
      () => {},
      true,
    );
    proxy = createServer((req, res) => void handle(req, res, () => res.writeHead(404).end()));
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    base = 'http://127.0.0.1:' + proxy.address().port;
    return session();
  }
  async function request(path, body, status = 200) {
    const res = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        ...(revision ? { 'x-hh-identity': revision } : {}),
      },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, path + ' ' + (result.code ?? result.error?.code ?? ''));
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return result;
  }
  async function session() {
    const result = await request('/hh-account/session?verifyProvider=0');
    revision = result.revision;
    return result.session;
  }
  const api = (path, ...args) => request('/hh-api/v1/' + path, ...args);
  const invite = () => api('devices/pairing', { transport: direct ? 'direct-e2ee' : 'hub' });
  async function connect() {
    if (direct) {
      await api('direct-access/settings', { enabled: true, host: '127.0.0.1', port: 0 });
      setDefaultCACertificates([
        ...ca,
        await readFile(join(dir, 'auth', 'direct-access', 'tls-cert.pem'), 'utf8'),
      ]);
    } else {
      for (let i = 0; i < 200 && !service.hubAccess.getStatus().connected; i++) await delay(10);
      assert.equal(service.hubAccess.getStatus().connected, true);
    }
  }
  async function register(name, transferGuest, password = secret()) {
    await request('/hh-account/register', {
      username: name + '@example.com',
      password,
      ...(transferGuest ? { transferGuest } : {}),
    });
    return (await session()).account;
  }
  async function missingCredential() {
    const bearer = JSON.parse(Buffer.from(cookie.split('=')[1], 'base64url')).token;
    for (const path of [
      'devices/pairing',
      'devices/pairing/clear',
      'devices/device/revoke',
      'devices/device/rename',
    ]) {
      const res = await fetch(service.url + '/v1/' + path, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
        body: JSON.stringify({ hostCredential: host, transport: direct ? 'direct-e2ee' : 'hub' }),
      });
      assert.equal(res.status, 403);
    }
  }
  async function getMain() {
    const bearer = cookie ? JSON.parse(Buffer.from(cookie.split('=')[1], 'base64url')).token : host;
    const res = await fetch(service.url + '/v1/conversations/main', {
      headers: { authorization: 'Bearer ' + bearer },
    });
    assert.equal(res.status, 200);
    return res.json();
  }
  function saveIdentity() {
    const saved = cookie;
    return async () => {
      cookie = saved;
      return start();
    };
  }
  const guest = await start();
  return {
    guest,
    getMain,
    saveIdentity,
    api,
    invite,
    register,
    get url() {
      return service.url;
    },
    connect,
    start,
    missingCredential,
    id,
  };
}

test('iOS push uses a public HTTPS origin and rejects shared service credentials', () => {
  const token = secret();
  const options = { HH_PUSH_SERVICE_URL: 'https://push.example.org' };
  assert.deepEqual(readConfig(options).iosPush, { origin: options.HH_PUSH_SERVICE_URL });
  assert.equal(readConfig({}).iosPush, undefined);
  for (const env of [
    { HH_PUSH_SERVICE_TOKEN: token },
    { ...options, HH_PUSH_SERVICE_TOKEN: token },
    { ...options, HH_PUSH_SERVICE_URL: 'http://push.example.org' },
    { ...options, HH_PUSH_SERVICE_URL: 'https://user:password@push.example.org' },
    { ...options, HH_PUSH_SERVICE_URL: 'https://push.example.org/path' },
    { ...options, HH_PUSH_SERVICE_TOKEN: 'short' },
  ]) {
    assert.throws(
      () => readConfig(env),
      (error) => /HH_PUSH_SERVICE/.test(error.message) && !error.message.includes(token),
    );
  }
});

for (const direct of [false, true]) {
  const label = direct ? 'Runtime Direct' : 'Runtime Hub';
  test(
    label + ' restores encrypted registrations and keeps Mac tests bound to one authorized phone',
    { timeout: 45000 },
    async (t) => {
      const push = await localPushService(t);
      const { api, invite, register, connect, start } = await fixture(t, direct, undefined, push);
      await register('host-push-test');
      await connect();
      const policy = direct ? { directChannel } : { allowInsecureLoopbackHttp: true };
      const path = 'devices/push/settings/test';
      async function phone() {
        const paired = await pairEncryptedMobileDevice((await invite()).pairingUri, {
          ...policy,
          deviceName: 'phone',
          platform: 'ios',
        });
        push.hosts.add(paired.hostSignPublic);
        const mobile = await createMobileEncryptedTransport({ ...paired, ...policy }, {});
        t.after(() => mobile.close());
        const client = createDeviceClient(mobile);
        const {
          device: { deviceId },
        } = await client.session();
        const update = (token, kinds) =>
          mobile.gateway.request('POST', '/v1/devices/push', {
            v: 2,
            provider: 'apns',
            installationId: randomUUID(),
            kinds,
            appId: 'com.hiharness.mobile',
            token,
          });
        return { client, deviceId, update, mobile };
      }
      const first = await phone(),
        second = await phone();
      const a = { deviceId: first.deviceId },
        b = { deviceId: second.deviceId };
      await api(path, a, 409);
      await api(path, { deviceId: 'not-authorized' }, 403);
      await api(path, { ...a, token: push.token }, 400);
      await assert.rejects(first.client.testDevicePush(second.deviceId));
      const preferences = 'devices/push/settings';
      assert.deepEqual((await api(preferences)).settings.deviceIds, [
        first.deviceId,
        second.deviceId,
      ]);
      await first.update(secret(), ['speak']);
      const saved = (await api(preferences)).settings;
      assert.deepEqual(saved.deviceIds, [first.deviceId, second.deviceId]);
      await api(preferences, { ...saved, deviceIds: [second.deviceId], progress: 'off' });
      await first.update(secret(), ['speak', 'progress']);
      assert.deepEqual((await api(preferences)).settings.deviceIds, [second.deviceId]);
      await assert.rejects(second.update(push.token, ['chat']), { status: 400 });
      await assert.rejects(second.update(push.token, ['progress', 'progress']), { status: 400 });
      await second.update(secret(), []);
      assert.deepEqual((await api(preferences)).settings, {
        ...saved,
        deviceIds: [second.deviceId],
        progress: 'off',
      });
      const phones = await api('devices');
      assert.deepEqual(
        phones.items.find((d) => d.deviceId === first.deviceId).mobileReminderKinds,
        ['speak', 'progress'],
      );
      assert.equal(
        phones.items.find((d) => d.deviceId === second.deviceId).mobilePushRegistered,
        true,
      );
      assert.deepEqual(
        phones.items.find((d) => d.deviceId === second.deviceId).mobileReminderKinds,
        [],
      );
      assert.ok(!JSON.stringify(phones).includes(push.token));
      await second.update(push.token);
      await second.mobile.gateway.request('POST', '/v1/devices/push/disable', {});
      await api(path, b, 409);
      assert.equal(
        (await api('devices')).items.find((d) => d.deviceId === second.deviceId)
          .mobileReminderKinds,
        undefined,
      );
      await second.update(push.token, ['progress', 'todo']);
      await api('devices/' + first.deviceId + '/revoke', {});
      await api(path, a, 403);
      first.mobile.close();
      second.mobile.close();
      await start();
      const restored = await api(preferences);
      assert.equal(restored.deliveryEnabled, false);
      assert.deepEqual(restored.settings, {
        ...saved,
        deviceIds: [second.deviceId],
        progress: 'off',
      });
      assert.deepEqual(
        (await api('devices')).items.find((d) => d.deviceId === second.deviceId)
          .mobileReminderKinds,
        ['progress', 'todo'],
      );
      // No phone connection and no new token upload after the Runtime restart.
      const test = await api(path, b);
      assert.equal(test.accepted, true);
      assert.equal(push.issued.length, 1);
      assert.equal(push.issued[0].path, '/v1/push/test');
      assert.equal(push.issued[0].body.token, push.token);
      assert.deepEqual(push.traces[0], { source: 'mac_test', traceId: test.traceId });
      await api(path, b, 429);
      assert.equal(push.issued.length, 1);
      await api('devices/' + second.deviceId + '/revoke', {});
      await start();
      await api(path, b, 403);
    },
  );
  test(
    label + ' cancels a desktop-read task and sends one alert for the unread task',
    { timeout: 45000 },
    async (t) => {
      const push = await localPushService(t);
      push.env.HH_PUSH_AUTO_DELIVERY = '1';
      const { api, invite, register, connect } = await fixture(t, direct, undefined, push);
      await register('test-mobile-reminders');
      await connect();
      const policy = direct ? { directChannel } : { allowInsecureLoopbackHttp: true };
      const paired = await pairEncryptedMobileDevice((await invite()).pairingUri, {
        ...policy,
        deviceName: 'iPhone',
        platform: 'ios',
      });
      push.hosts.add(paired.hostSignPublic);
      const mobile = await createMobileEncryptedTransport({ ...paired, ...policy }, {});
      t.after(() => mobile.close());
      const { device } = await createDeviceClient(mobile).session();
      const v2 = {
        v: 2,
        appId: 'com.hiharness.mobile',
        provider: 'apns',
        installationId: '0dad6ae5-fd3d-4152-9779-afa7e6007e60',
        token: push.token,
      };
      const bind = (data) => mobile.gateway.request('POST', '/v1/devices/push', data);
      await assert.rejects(bind({ ...v2, provider: 'fcm' }), { status: 400 });
      await assert.rejects(bind({ ...v2, deviceId: device.deviceId }), { status: 400 });
      assert.deepEqual(await bind(v2), { ok: true });
      const path = 'devices/push/settings';
      const defaults = await api(path);
      assert.equal(defaults.deliveryEnabled, true);
      assert.deepEqual(defaults.settings, {
        speak: 'normal',
        progress: 'normal',
        todo: 'normal',
        delaySeconds: 15,
        deviceIds: [device.deviceId],
      });
      const settings = { ...defaults.settings, enabled: true, delaySeconds: 5 };
      await api(path, { ...settings, enabled: 'false' }, 400);
      await api(path, { ...settings, enabled: false });
      assert.deepEqual((await api(path)).settings, { ...settings, enabled: false });
      await assert.rejects(createDeviceClient(mobile).setPushSettings(settings));
      await api(path, { ...settings, deviceIds: ['unknown'] }, 403);
      assert.deepEqual((await api(path, settings)).settings, settings);
      assert.deepEqual((await api(path)).settings, settings);
      const desktop = createChatClient({
        request: (path, method, body) => api(path.slice(4), body),
      });
      const goal = await desktop.followGoal({ title: 'Push fixtures', description: 'Run locally' });
      const create = (title) =>
        desktop.createTask(goal.goalId, {
          worker: 'human',
          title,
          description: 'Confidential',
          doneWhen: [],
          dependsOn: [],
        });
      const read = await create('Read');
      assert.ok(read.taskId);
      await api('notifications/items/read', { kind: 'todo', ids: [read.taskId] });
      await delay(5300);
      assert.equal(push.issued.length, 0);
      const unread = await create('Unread');
      assert.notEqual(unread.taskId, read.taskId);
      assert.equal(push.issued.length, 0);
      for (let i = 0; i < 90 && !push.issued.length; i++) await delay(100);
      assert.equal(push.issued.length, 1);
      assert.equal(push.issued[0].path, '/v1/push/notice');
      assert.deepEqual(push.issued[0].body, {
        token: push.token,
        appId: 'com.hiharness.mobile',
        binding: createHash('sha256').update(device.deviceId).digest('hex'),
        id: push.traces[0].traceId,
        kind: push.traces[0].source,
      });
      const reference = createHash('sha256').update(push.traces[0].traceId).digest('hex');
      const lookup = () => createDeviceClient(mobile).resolvePushNotices([reference]);
      const notice = { kind: 'todo', id: unread.taskId };
      await assert.rejects(createDeviceClient(mobile).resolvePushNotices([unread.taskId]), {
        status: 400,
      });
      assert.deepEqual(await lookup(), { items: [{ reference, notice, read: false }] });
      await api('notifications/items/read', { kind: 'todo', ids: [unread.taskId] });
      assert.deepEqual(await lookup(), { items: [{ reference, notice, read: true }] });
      for (let i = 0; i < 40 && !push.reads.length; i++) await delay(50);
      assert.deepEqual(push.reads, [push.traces[0].traceId]);
      assert.equal(push.issued.length, 1);
    },
  );
  test(
    label + ' only sends the current iOS session’s registered test alert',
    { timeout: 45000 },
    async (t) => {
      const push = await localPushService(t);
      const { api, invite, register, connect } = await fixture(t, direct, undefined, push);
      await register('test-push');
      await connect();
      async function open(platform = 'ios') {
        const policy = direct ? { directChannel } : { allowInsecureLoopbackHttp: true };
        const paired = await pairEncryptedMobileDevice((await invite()).pairingUri, {
          ...policy,
          deviceName: 'phone',
          platform,
        });
        push.hosts.add(paired.hostSignPublic);
        const mobile = await createMobileEncryptedTransport({ ...paired, ...policy }, {});
        t.after(() => mobile.close());
        const { device } = await createDeviceClient(mobile).session();
        return {
          device,
          bind: (input) => mobile.gateway.request('POST', '/v1/devices/push', input),
          test: (input = {}) => mobile.gateway.request('POST', '/v1/devices/push/test', input),
          disable: (input = {}) =>
            mobile.gateway.request('POST', '/v1/devices/push/disable', input),
          logout: () => createDeviceClient(mobile).logout(),
        };
      }
      const phone = await open();
      const other = await open();
      const android = await open('android');
      const token = push.token;
      await assert.rejects(android.bind({ token }), { status: 403 });
      await assert.rejects(phone.bind({ token: 'not-hex' }), { status: 400 });
      await assert.rejects(phone.bind({ token, deviceId: other.device.deviceId }), { status: 400 });
      await assert.rejects(phone.test(), { status: 409 });
      assert.deepEqual(await phone.bind({ token: secret() }), { ok: true });
      await assert.rejects(phone.test(), { status: 403 });
      assert.deepEqual(await phone.bind({ token }), { ok: true });
      await assert.rejects(other.test(), { status: 409 });
      await assert.rejects(phone.test({ token }), { status: 400 });
      await assert.rejects(phone.test({ message: 'private' }), { status: 400 });
      await assert.rejects(other.disable({ deviceId: phone.device.deviceId }), { status: 400 });
      assert.deepEqual(await other.disable(), { ok: true });
      assert.deepEqual(push.issued, []);
      assert.deepEqual(await phone.test(), { accepted: true });
      assert.deepEqual(push.issued, [
        {
          path: '/v1/push/test',
          body: {
            token,
            appId: 'com.hiharness.mobile',
            binding: createHash('sha256').update(phone.device.deviceId).digest('hex'),
          },
        },
      ]);
      await assert.rejects(phone.test(), { status: 429 });
      assert.deepEqual(await phone.disable(), { ok: true });
      assert.equal(push.issued.length, 1);
      await assert.rejects(phone.test(), { status: 409 });
      await phone.bind({ token });
      await other.bind({ token });
      await other.logout();
      await assert.rejects(other.test(), { status: 401 });
      assert.equal((await api('devices/' + phone.device.deviceId + '/revoke', {})).revoked, true);
      const revoked = (error) => error.status === 401 || error.code === 'session_unknown';
      await assert.rejects(phone.test(), revoked);
      await assert.rejects(phone.bind({ token }), revoked);
      const expiring = await open();
      await expiring.bind({ token });
      const future = Date.now() + 31 * 86400_000;
      const clock = t.mock.method(Date, 'now', () => future);
      try {
        await assert.rejects(expiring.test(), { status: 401 });
        await assert.rejects(expiring.bind({ token }), { status: 401 });
      } finally {
        clock.mock.restore();
      }
      assert.equal(push.issued.length, 1);
    },
  );

  for (const version of ['0.1.0', '0.2.0', '0.3.0-dev.0'])
    test(
      label + ' rejects a simulated ' + version + ' manifest before activation',
      { timeout: 30000 },
      async (t) => {
        const { api, id } = await fixture(t, direct, version);
        const entry = (await api('plugins')).items.find((item) => item.manifest.id === id);
        assert.equal(entry.error, 'plugin_upgrade_required');
        assert.deepEqual(entry.routes, []);
        const denial = await api('plugins/' + id + '/enable', {}, 403);
        assert.equal(denial.error, 'plugin_upgrade_required');
      },
    );
  for (const upgrade of [false, true])
    test(
      label + ' through desktop proxy, ' + (upgrade ? 'retained guest data' : 'independent email'),
      { timeout: 45000 },
      async (t) => {
        const runtime = await fixture(t, direct);
        const {
          guest,
          getMain,
          saveIdentity,
          api,
          invite: ticket,
          register,
          connect,
          start,
          missingCredential,
        } = runtime;
        const initial = await getMain();
        await connect();
        await api('devices/pairing', { transport: direct ? 'direct-e2ee' : 'hub' }, 403);
        assert.deepEqual((await api('devices')).items, []);
        const password = secret();
        const owner = await register(
          'owner',
          upgrade ? guest.account.accountId : undefined,
          password,
        );
        assert.equal(owner.accountId === guest.account.accountId, upgrade);
        const desktopSources = async () => (await api('chat/references')).map((s) => s.id);
        assert.deepEqual(await desktopSources(), upgrade ? referenceIds : []);
        const main = await getMain();
        if (upgrade) assert.equal(initial.conversationId, main.conversationId);
        await connect();
        await missingCredential();
        const cleared = await ticket();
        assert.equal((await api('devices/pairing/clear', {})).ok, true);
        const policy = direct ? { directChannel } : { allowInsecureLoopbackHttp: true };
        await assert.rejects(
          pairEncryptedMobileDevice(cleared.pairingUri, policy),
          /invalid_or_expired_pair_code/,
        );
        const { pairingUri } = await ticket();
        const invite = parseHubPairingUri(pairingUri, policy);
        assert.ok(pairingUri.startsWith('hhpair://v1?d='));
        assert.equal(invite.transport, direct ? 'direct-e2ee' : 'hub');
        assert.equal(Boolean(invite.directUrl), direct);
        assert.equal(Boolean(invite.relayUrl), !direct);
        if (direct) {
          await assert.rejects(pairEncryptedMobileDevice(pairingUri), /pinning unavailable/);
          const wrongPin = {
            ...invite,
            tlsFingerprintSha256: randomBytes(32).toString('base64url'),
          };
          await assert.rejects(
            pairEncryptedMobileDevice(
              'hhpair://v1?d=' + Buffer.from(JSON.stringify(wrongPin)).toString('base64url'),
              policy,
            ),
            /SPKI mismatch/,
          );
        }
        const mobile = await pairEncryptedMobileDevice(pairingUri, {
          ...policy,
          deviceName: upgrade ? 'Android Device' : 'phone',
          ...(!upgrade ? { platform: 'ios' } : {}),
        });
        const phone = await createMobileEncryptedTransport({ ...mobile, ...policy }, {});
        t.after(() => phone.close());
        const [session, me, agents] = await Promise.all([
          createDeviceClient(phone).session(),
          phone.gateway.me(),
          phone.gateway.agents(),
        ]);
        const [grant] = (await api('devices')).items;
        assert.equal(session.account.accountId, owner.accountId);
        assert.equal(session.device.deviceId, grant.deviceId);
        assert.equal(grant.platform, upgrade ? 'android' : 'ios');
        assert.equal(me.accountId, owner.accountId);
        assert.ok(agents.items.length);
        assert.equal((await phone.gateway.main()).conversationId, main.conversationId);
        const chat = createChatClient(phone, { includeEvents: true });
        assert.deepEqual(await desktopSources(), referenceIds);
        assert.deepEqual(
          (await chat.referenceSources()).map((s) => s.id),
          referenceIds,
        );
        for (const sourceId of referenceIds) {
          const input = { sourceId, id: 'history' };
          const page = await chat.referenceSessions({ sourceId });
          assert.equal(page.items[0].title, 'Owner question');
          assert.equal((await api('chat/references/list', { sourceId })).items[0].id, input.id);
          assert.match((await chat.prepareReference(input)).contextText, /Owner question/);
        }
        const info = await chat.mainConversation();
        assert.equal(info.conversationId, main.conversationId);
        assert.equal(
          (await chat.get(info.conversationId, 40, { paged: true })).conversationId,
          main.conversationId,
        );
        await assert.rejects(phone.request('/v1/memory-store/status'), { status: 404 });
        const deviceId = mobile.deviceId;
        const open = async (address) => {
          const channel = direct
            ? directChannel(address, invite.hostId, deviceId, invite.tlsFingerprintSha256)
            : createHubRelayChannel({
                ...invite,
                ...policy,
                relayUrl: address,
                deviceId,
              });
          const sec = await createSecureTransport({
            ...invite,
            channel,
            deviceIdentity: mobile.deviceIdentity,
            syncMode: 'invalidate',
          });
          t.after(() => sec.close());
          return sec;
        };
        const first = await open(invite.directUrl ?? invite.relayUrl);
        const duplicate = await ticket();
        await assert.rejects(
          pairEncryptedMobileDevice(duplicate.pairingUri, {
            ...policy,
            deviceIdentity: mobile.deviceIdentity,
          }),
        );
        assert.equal((await api('devices')).items.length, 1);
        await first.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'Updated' });
        const renamed = await api('devices/' + grant.deviceId + '/rename', { alias: 'Desk' });
        assert.equal(renamed.device.deviceName, 'Updated');
        const restart = saveIdentity();
        const other = await register('other');
        assert.notEqual(other.accountId, owner.accountId);
        assert.deepEqual(await desktopSources(), []);
        for (const sourceId of referenceIds) {
          await api('chat/references/list', { sourceId }, 404);
          await api('chat/references/prepare', { sourceId, id: 'history' }, 404);
        }
        assert.deepEqual((await api('devices')).items, []);
        assert.equal(
          (await api('devices/' + grant.deviceId + '/rename', { alias: 'unauthorized' })).device,
          false,
        );
        assert.equal((await first.chat.request('/v1/me')).accountId, owner.accountId);
        assert.equal((await api('devices/' + grant.deviceId + '/revoke', {})).revoked, false);
        const secondPair = await pairEncryptedMobileDevice((await ticket()).pairingUri, {
          ...policy,
          deviceName: 'Other account',
        });
        const secondPhone = await createMobileEncryptedTransport({ ...secondPair, ...policy }, {});
        t.after(() => secondPhone.close());
        assert.deepEqual(await createChatClient(secondPhone).referenceSources(), []);
        assert.deepEqual(await desktopSources(), []);
        const [otherGrant] = (await api('devices')).items;
        assert.equal((await api('devices/' + otherGrant.deviceId + '/revoke', {})).revoked, true);
        assert.equal((await restart()).account.accountId, owner.accountId);
        await connect();
        const restored = parseHubPairingUri((await ticket()).pairingUri, policy);
        assert.equal(restored.hostId, invite.hostId);
        assert.equal(restored.hostSignPublic, invite.hostSignPublic);
        assert.equal((await api('devices')).items[0].alias, 'Desk');
        const address = restored.directUrl ?? restored.relayUrl;
        const sec = await open(address);
        assert.equal((await sec.chat.request('/v1/auth/session')).device.deviceId, grant.deviceId);
        assert.deepEqual(
          (await sec.chat.request('/v1/chat/references')).map((s) => s.id),
          referenceIds,
        );
        const ready = Promise.withResolvers(),
          closed = Promise.withResolvers();
        sec.sync(undefined, { message: ready.resolve, error: ready.reject, close: closed.resolve });
        assert.equal((await ready.promise).accountId, owner.accountId);
        await missingCredential();
        assert.equal((await api('devices/' + grant.deviceId + '/revoke', {})).revoked, true);
        await closed.promise;
        assert.deepEqual(await desktopSources(), upgrade ? referenceIds : []);
        assert.deepEqual((await api('devices')).items, []);
        await assert.rejects(
          sec.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'revoked' }),
        );
        await assert.rejects(sec.chat.request('/v1/me'), /untrusted_device/);
        await assert.rejects(open(address), /untrusted_device/);
        const issue = async () => (await ticket()).pairingUri;
        const scan = (uri) =>
          pairEncryptedMobileDevice(uri, {
            ...policy,
            deviceIdentity: mobile.deviceIdentity,
            deviceName: 'iPhone',
          });
        await scan(await issue());
        const revokedSession = sec.sessionId;
        await assert.rejects(
          sec.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'stale' }),
          /session_unknown/,
        );
        assert.equal(sec.sessionId, revokedSession);
        const stale = await open(address);
        const prior = await stale.chat.request('/v1/auth/session');
        assert.notEqual(prior.device.deviceId, grant.deviceId);
        assert.equal(prior.device.platform, 'ios');
        await stale.chat.request('/v1/auth/logout', 'POST', {});
        await assert.rejects(stale.chat.request('/v1/me'));
        const replacement = await issue();
        const race = await Promise.allSettled([scan(replacement), scan(replacement)]);
        assert.equal(race.filter((x) => x.status === 'fulfilled').length, 1);
        await assert.rejects(
          stale.chat.request('/v1/client/device-profile', 'POST', { deviceName: 'stale' }),
          /session_unknown/,
        );
        const renewed = await open(address);
        const latest = await renewed.chat.request('/v1/auth/session');
        assert.notEqual(latest.device.deviceId, prior.device.deviceId);
        assert.deepEqual(
          (await api('devices')).items.map((item) => item.deviceId),
          [latest.device.deviceId],
        );
        await assert.rejects(
          renewed.chat.request('/v1/devices/pairing', 'POST', { transport: 'hub' }),
          { status: 404 },
        );
        // A password-only device does not inherit another device's pairing.
        const login = await fetch(runtime.url + '/v1/devices/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            username: 'owner@example.com',
            password,
            deviceName: 'Unpaired',
            platform: 'ios',
          }),
        });
        assert.equal(login.status, 200);
        const { token } = await login.json();
        const sources = await fetch(runtime.url + '/v1/chat/references', {
          headers: { authorization: 'Bearer ' + token },
        });
        assert.equal(sources.status, 200);
        assert.deepEqual(await sources.json(), []);
      },
    );
}
