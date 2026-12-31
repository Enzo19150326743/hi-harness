import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createLocalCaAndLeafCert } from '../../../tests/support/local-cert.mjs';
import { startGateway, createDeviceExecutors } from '../dist/index.js';

const owner = {
  principalId: 'owner',
  scope: { tenantId: 'tenant', accountId: 'owner', agentId: 'main' },
};
const auth = {
  type: 'auth',
  version: 1,
  agentId: 'main',
  token: 'local',
  adapter: 'example',
  platform: 'macos',
  name: 'Mac',
};
const paired = {
  deviceId: 'existing',
  deviceName: 'Phone',
  grantSource: 'pairing',
  platform: 'android',
};
const response = (ws, id, result = { ok: true }) =>
  ws.send(JSON.stringify({ version: 1, id, result }));
const next = async (ws) =>
  JSON.parse((await once(ws, 'message', { signal: AbortSignal.timeout(3000) }))[0].toString());

async function setup(t, listPaired) {
  const devices = createDeviceExecutors(listPaired);
  const lifetime = new AbortController();
  let valid = true;
  const deps = {
    status: { execution: 'external' },
    deviceExecutors: devices,
    authenticate: async (token) => {
      if (!valid || !['local', 'paired'].includes(token)) throw new Error('invalid');
      return owner;
    },
    authenticateExecutor: async (token) => {
      return {
        context: await deps.authenticate(token),
        device: token === 'paired' ? paired : null,
      };
    },
  };
  const options = { host: '127.0.0.1', port: 0 };
  const local = await startGateway(options, deps);
  t.after(() => local.close());
  const connect = async (gateway = local, update = {}, ca) => {
    const ws = new WebSocket(gateway.url.replace(/^http/, 'ws') + '/v1/devices/executor', { ca });
    await once(ws, 'open');
    ws.send(JSON.stringify({ ...auth, ...update }));
    return ws;
  };
  const client = devices.client(owner, 'example', lifetime.signal);
  return {
    devices,
    deps,
    connect,
    client,
    lifetime,
    expire: () => {
      valid = false;
    },
    options,
  };
}

test('executors can retry a slow handshake but stop on rejected credentials', async (t) => {
  const { connect, deps, client } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(
    deps,
    'authenticate',
    async () => {
      t.mock.timers.tick(5000);
      return owner;
    },
    { times: 1 },
  );
  const closed = async (ws) => (await once(ws, 'close', { signal: AbortSignal.timeout(2000) }))[0];
  assert.notEqual(await closed(await connect()), 1008);
  assert.deepEqual(await client.list(), []);
  assert.equal((await next(await connect())).type, 'ready');
  assert.equal(await closed(await connect(undefined, { token: 'invalid' })), 1008);
});

test('loopback and Direct TLS share scoped routing, reject impersonation and stop on revocation', async (t) => {
  const { devices, deps, connect, client, options, lifetime } = await setup(t, async () => [
    { ...paired, online: true },
    { ...paired, deviceId: 'old', alias: 'Tablet', online: false },
    { ...paired, deviceId: 'password', grantSource: 'password' },
  ]);
  const dir = await mkdtemp(join(tmpdir(), 'hi-device-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { caPem, leafCertPem, leafKeyPem } = createLocalCaAndLeafCert();
  const tls = { certFile: join(dir, 'cert.pem'), keyFile: join(dir, 'key.pem') };
  await writeFile(tls.certFile, leafCertPem);
  await writeFile(tls.keyFile, leafKeyPem, { mode: 0o600 });
  const direct = await startGateway(
    { ...options, surface: 'direct_access', tls, allowedHosts: ['127.0.0.1'] },
    deps,
  );
  t.after(() => direct.close());
  const mac = await connect();
  assert.equal((await next(mac)).type, 'ready');
  const remote = { token: 'paired', platform: 'android' };
  for (const invalid of [auth, { ...remote, platform: 'ios' }, { ...remote, agentId: 'other' }]) {
    const rejected = await connect(direct, invalid, caPem);
    await once(rejected, 'close', { signal: AbortSignal.timeout(2000) });
  }
  const discover = () => client.list({ includePaired: true });
  const before = await discover();
  assert.deepEqual(
    before.map((d) => [d.name, d.connected, d.online]),
    [
      ['Mac', undefined, undefined],
      ['Phone', false, true],
      ['Tablet', false, false],
    ],
  );
  assert.notEqual(before[1].id, paired.deviceId);
  await assert.rejects(client.invoke(before[1].id, { type: 'inspect' }));
  const phone = await connect(direct, remote, caPem);
  assert.equal((await next(phone)).type, 'ready');
  const list = await client.list();
  assert.deepEqual(
    list.map((d) => d.name),
    ['Mac', 'Phone'],
  );
  const [localId, id] = list.map((d) => d.id);
  assert.deepEqual(
    (await discover()).map((d) => d.name),
    ['Mac', 'Phone', 'Tablet'],
  );
  const delegated = devices.client({ ...owner, delegationRef: 'd' }, auth.adapter, lifetime.signal);
  assert.deepEqual(await delegated.list({ includePaired: true }), []);
  const observer = devices.client(owner, auth.adapter, new AbortController().signal);
  const status = observer.invoke(id, { type: 'status' });
  const probe = await next(phone);
  const request = client.invoke(id, { type: 'inspect', runId: 'active' });
  const incoming = next(phone);
  response(phone, probe.id);
  await status;
  const frame = await incoming;
  assert.notEqual(id, paired.deviceId);
  for (const other of [
    devices.client(owner, 'unrelated', lifetime.signal),
    devices.client(
      { ...owner, scope: { ...owner.scope, agentId: 'other' } },
      auth.adapter,
      lifetime.signal,
    ),
    devices.client({ ...owner, delegationRef: 'd' }, auth.adapter, lifetime.signal),
  ]) {
    assert.deepEqual(await other.list(), []);
    await assert.rejects(other.invoke(id, {}));
  }
  assert.equal(frame.action.type, 'inspect');
  await assert.rejects(client.invoke(id, { type: 'duplicate', runId: 'other' }), /busy/);
  const result = { ok: true, data: 'x'.repeat(200000) };
  response(phone, frame.id, result);
  assert.deepEqual(await request, result);
  const refused = client.invoke(id, { type: 'inspect', runId: 'other' });
  response(phone, (await next(phone)).id, { ok: false });
  assert.deepEqual(await refused, { ok: false });
  const query = client.invoke(id, { type: 'apps' });
  response(phone, (await next(phone)).id);
  await query;
  lifetime.abort();
  const release = await next(phone);
  assert.deepEqual(release.action, { type: 'release', runId: 'active' });
  response(phone, release.id);
  const pending = observer.invoke(id, { type: 'change' });
  await next(phone);
  devices.revoke(owner.scope, paired.deviceId);
  await assert.rejects(pending, /unknown/);
  assert.deepEqual(
    (await observer.list()).map((d) => d.id),
    [localId],
  );
  await assert.rejects(observer.invoke(id, {}));
});

test('a command cancelled before dispatch does not claim a run for teardown', async (t) => {
  const { connect, client, lifetime } = await setup(t);
  const ws = await connect();
  await next(ws);
  const [{ id }] = await client.list();
  await assert.rejects(client.invoke(id, { type: 'open', runId: 'unsent' }, AbortSignal.abort()), {
    name: 'AbortError',
  });
  lifetime.abort();
  const release = await next(ws);
  assert.deepEqual(release.action, { type: 'release' });
  response(ws, release.id);
});

test('a late reply stays isolated and teardown releases the run before the next activation', async (t) => {
  const { connect, client, devices, lifetime, expire } = await setup(t);
  const ws = await connect();
  await next(ws);
  const [{ id }] = await client.list();
  const controller = new AbortController();
  const first = client.invoke(id, { type: 'open', runId: 'active' }, controller.signal);
  const frame = await next(ws);
  // The device completed the action, but its reply is still in flight.
  controller.abort();
  await assert.rejects(first, /unknown/);
  assert.equal((await next(ws)).cancel, frame.id);
  const second = client.invoke(id, { type: 'second' });
  const nextFrame = await next(ws);
  response(ws, frame.id, { ok: true, stale: true });
  response(ws, nextFrame.id);
  assert.deepEqual(await second, { ok: true });
  const cleanup = client.invoke(id, { type: 'release', runId: 'active' });
  lifetime.abort();
  await assert.rejects(cleanup, { name: 'AbortError' });
  const fresh = devices.client(owner, auth.adapter, new AbortController().signal);
  const third = fresh.invoke(id, { type: 'third' });
  const release = await next(ws);
  assert.deepEqual(release.action, { type: 'release', runId: 'active' });
  response(ws, release.id);
  const last = await next(ws);
  assert.equal(last.action.type, 'third');
  response(ws, last.id);
  assert.deepEqual(await third, { ok: true });
  const closed = once(ws, 'close');
  const replacement = await connect();
  await next(replacement);
  assert.equal((await closed)[0], 1008);
  await assert.rejects(fresh.invoke(id, {}));
  const [newDevice] = await fresh.list();
  assert.notEqual(newDevice.id, id);
  expire();
  await assert.rejects(fresh.invoke(newDevice.id, {}));
  assert.deepEqual(await fresh.list(), []);
});
