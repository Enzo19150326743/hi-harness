import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { startHubRelayServer } from '../dist/index.js';

const hostId = 'a'.repeat(24);
const deviceId = 'b'.repeat(24);
const auth = (token) => ({ authorization: 'Bearer ' + token });

async function setup(t, maxRequestsPerMinute) {
  const server = await startHubRelayServer({ host: '127.0.0.1', port: 0, maxRequestsPerMinute });
  t.after(() => server.close());
  return {
    ...server,
    hostUrl: server.url.replace('http:', 'ws:') + '/v1/relay/host?hostId=' + hostId,
  };
}

test('loopback proxy opt-in shares per-client limits across WebSocket and HTTP', async (t) => {
  const previous = process.env.HUB_TRUST_LOOPBACK_PROXY;
  t.after(() => {
    if (previous === undefined) delete process.env.HUB_TRUST_LOOPBACK_PROXY;
    else process.env.HUB_TRUST_LOOPBACK_PROXY = previous;
  });
  for (const enabled of [false, true]) {
    if (enabled) process.env.HUB_TRUST_LOOPBACK_PROXY = '1';
    else delete process.env.HUB_TRUST_LOOPBACK_PROXY;
    const relay = await setup(t, 1);
    const host = new WebSocket(relay.hostUrl, {
      headers: { ...auth(relay.hostToken), 'x-real-ip': '192.0.2.1' },
    });
    await once(host, 'open');
    assert.equal(relay.stats().hosts[0].ip, enabled ? '192.0.2.1' : '127.0.0.1');
    const request = async (ip) => {
      const headers = ip ? { 'x-real-ip': ip } : {};
      const options = { method: 'POST', headers, body: '{}' };
      return (await fetch(relay.url + '/v1/relay/rpc', options)).status;
    };
    assert.equal(await request('192.0.2.1'), 429);
    assert.equal(await request('2001:db8::1'), enabled ? 400 : 429);
    assert.equal(await request(), enabled ? 400 : 429);
    assert.equal(await request('invalid'), 429);
    assert.equal(await request('192.0.2.2, 192.0.2.3'), 429);
  }
});

test('health, token-free admin shell and static web preflight', async (t) => {
  const { url, adminUrl, adminToken, hostToken } = await setup(t);
  assert.equal((await (await fetch(url + '/healthz')).json()).ok, true);
  assert.equal(adminUrl, url + '/admin');
  const admin = await fetch(adminUrl);
  assert.equal(admin.status, 200);
  const html = await admin.text();
  assert.match(html, /\/api\/stats/);
  for (const token of [adminToken, hostToken, 'localStorage']) assert.ok(!html.includes(token));
  const preflight = await fetch(url + '/v1/relay/rpc', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://web.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-headers'), /content-type/i);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);
  await assert.rejects(
    startHubRelayServer({ port: 0, hostToken: 'same', adminToken: 'same' }),
    /distinct/,
  );
});

test(
  'roles are isolated and opaque HTTP and WebSocket traffic reaches its host',
  { timeout: 15000 },
  async (t) => {
    const { url, hostUrl, hostToken, adminToken } = await setup(t);
    const stats = url + '/api/stats';
    const kick = url + '/api/hosts/' + hostId + '/disconnect';
    for (const headers of [{}, auth(adminToken)]) {
      const ws = new WebSocket(hostUrl, { headers });
      const [, response] = await once(ws, 'unexpected-response');
      assert.equal(response.statusCode, 401);
      response.resume();
    }
    assert.equal((await fetch(stats)).status, 401);
    assert.equal((await fetch(stats, { headers: auth(hostToken) })).status, 401);
    assert.equal((await fetch(kick, { method: 'POST', headers: auth(hostToken) })).status, 401);

    const host = new WebSocket(hostUrl, { headers: auth(hostToken) });
    await once(host, 'open');
    const envelope = { v: 1, type: 'rpc_req', ciphertext: 'a'.repeat(2 * 1024 * 1024) };
    const pending = once(host, 'message');
    const response = fetch(url + '/v1/relay/rpc', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ targetHostId: hostId, deviceId, envelope }),
    });
    const packet = JSON.parse((await pending)[0]);
    assert.equal(packet.kind, 'rpc_req');
    assert.deepEqual(packet.envelope, envelope);
    host.send(JSON.stringify({ kind: 'rpc_res', reqId: packet.reqId, status: 200, envelope }));
    const res = await response;
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await res.json(), { envelope });

    const opened = once(host, 'message');
    const stream = new WebSocket(
      url.replace('http:', 'ws:') + '/v1/relay/stream?hostId=' + hostId + '&deviceId=' + deviceId,
      { headers: { 'user-agent': 'Android Chrome/100' } },
    );
    await once(stream, 'open');
    const { streamId } = JSON.parse((await opened)[0]);
    const frame = { envelope: { type: 'sync_frame', ciphertext: 'opaque' } };
    const received = once(host, 'message');
    stream.send(JSON.stringify(frame));
    const forwarded = JSON.parse((await received)[0]);
    assert.deepEqual(forwarded, { kind: 'stream_frame', streamId, ...frame });
    const inbound = once(stream, 'message');
    host.send(JSON.stringify(forwarded));
    assert.deepEqual(JSON.parse((await inbound)[0]), frame);
    const metadata = await (await fetch(stats, { headers: auth(adminToken) })).json();
    assert.equal(metadata.devices[0].uaHint, 'Android · Chrome');
    for (const key of ['deviceName', 'deviceModel', 'alias', 'hostName'])
      assert.ok(!JSON.stringify(metadata).includes(key));
    assert.equal(metadata.summary.activeStreams, 1);
    assert.equal(metadata.summary.rpcCount, 1);
    for (const value of [hostToken, adminToken, 'ciphertext', 'opaque'])
      assert.ok(!JSON.stringify(metadata).includes(value));
    const closed = Promise.all([once(host, 'close'), once(stream, 'close')]);
    assert.equal(
      (await (await fetch(kick, { method: 'POST', headers: auth(adminToken) })).json())
        .disconnected,
      true,
    );
    await closed;
  },
);

test('recent activity is bounded and expires independently from hourly rollups', async (t) => {
  const { createAnalytics } = await import('../dist/analytics.js');
  let time = Date.UTC(2026, 1, 1);
  const a = await createAnalytics({ logRetention: '2h', seenDevices: new Map(), now: () => time });
  const query = (type, q = '') => a.query(type, new URLSearchParams(q));
  for (let i = 0; i < 5001; i++) a.record('rpc', hostId, deviceId, 10);
  assert.equal(query('recent', 'limit=5000').events.length, 5000);
  time += 3 * 3600000;
  assert.deepEqual(query('recent').events, []);
  assert.equal(query('hourly').hourly[0].bytesRelayed, 50010);
  time += 720 * 3600000;
  assert.equal(query('hourly', 'hours=800').hourly[0].rpcCount, 5001);
  await a.close();
});

test('CORS host probe and admin-only metadata survive the configured restart boundary', async (t) => {
  const { mkdtemp, rm, readFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(tmpdir() + '/relay-');
  const options = { host: '127.0.0.1', port: 0, statsFile: dir + '/stats.json' };
  let server = await startHubRelayServer(options);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const get = async (path) =>
    (await fetch(server.url + '/api/' + path, { headers: auth(server.adminToken) })).json();
  const probe = async (online) => {
    const res = await fetch(server.url + '/v1/relay/host-status?hostId=' + hostId);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await res.json(), { ok: true, hostId, online });
  };
  await probe(false);
  const host = new WebSocket(server.url.replace('http', 'ws') + '/v1/relay/host?hostId=' + hostId, {
    headers: auth(server.hostToken),
  });
  await once(host, 'open');
  await probe(true);
  host.on('message', (raw) => {
    const { reqId } = JSON.parse(raw);
    host.send(JSON.stringify({ kind: 'rpc_res', reqId, envelope: { ciphertext: 'opaque' } }));
  });
  for (const id of [deviceId, 'c'.repeat(24)]) {
    await fetch(server.url + '/v1/relay/rpc', {
      method: 'POST',
      headers: { 'user-agent': 'private iPhone Safari/1' },
      body: JSON.stringify({
        deviceId: id,
        targetHostId: hostId,
        envelope: { ciphertext: 'opaque' },
      }),
    });
  }
  for (const type of ['recent', 'hourly']) {
    assert.equal((await fetch(server.url + '/api/analytics/' + type)).status, 401);
  }
  const filter = '?deviceId=' + deviceId;
  const rows = (await get('analytics/hourly' + filter)).hourly;
  assert.equal(rows[0].uaHint, 'iPhone · Safari');
  assert.equal(rows[0].rpcCount, 1);
  const overall = (await get('analytics/hourly')).hourly[0];
  assert.equal(overall.uniqueDevices, 2);
  assert.equal(overall.bytesRelayed, server.stats().summary.bytesRelayed);
  assert.deepEqual(
    (await get('analytics/recent' + filter)).events.map((d) => d.deviceId),
    [deviceId],
  );
  await server.close();
  const saved = await readFile(options.statsFile, 'utf8');
  for (const text of ['opaque', '127.0.0.1', 'private', server.hostToken, server.adminToken])
    assert.ok(!saved.includes(text));
  server = await startHubRelayServer(options);
  assert.deepEqual((await get('analytics/hourly' + filter)).hourly, rows);
  assert.equal(
    (await get('stats')).devices.find((d) => d.deviceId === deviceId).lastSeenAt,
    rows[0].lastSeenAt,
  );
});
test('data directory restores recent events, UTC cohorts and single-device heatmaps', async (t) => {
  const { createAnalytics } = await import('../dist/analytics.js');
  const { mkdtemp, rm, stat } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dataDir = await mkdtemp(tmpdir() + '/analytics-');
  const day = 86400000,
    firstSeenAt = Date.now() - day;
  const seenDevices = new Map([
    [deviceId, { deviceId, hostId, firstSeenAt, lastSeenAt: firstSeenAt }],
  ]);
  let time = firstSeenAt;
  const a = await createAnalytics({ dataDir, logRetention: '7d', seenDevices, now: () => time });
  a.record('rpc', hostId, deviceId, 12);
  time += day;
  a.record('stream_open', hostId, deviceId, 30);
  a.record('rpc', hostId, 'd'.repeat(24), 50);
  await a.close();
  for (const file of ['hourly-analytics.json', 'recent-events.json'])
    assert.equal((await stat(dataDir + '/' + file)).mode & 0o777, 0o600);
  const server = await startHubRelayServer({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    logRetention: '7d',
  });
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const api = server.url + '/api/analytics/';
  assert.equal((await fetch(api + 'summary')).status, 401);
  const get = async (p) => (await fetch(api + p, { headers: auth(server.adminToken) })).json();
  const s = await get('summary?days=7&deviceId=' + deviceId);
  assert.equal(s.heatmap.length, 7);
  assert.equal(s.heatmap[6].hours.length, 24);
  assert.equal(s.heatmap[6].hours[new Date(time).getUTCHours()].bytesRelayed, 30);
  assert.equal(s.d1Retention, 1);
  assert.equal(s.d7Retention, null);
  assert.equal(s.todayActiveDevices, 1);
  assert.equal((await get('summary')).todayActiveDevices, 2);
  assert.equal((await get('recent')).events.length, 3);
});

test(
  'managed tokens bind across restarts, release slots and isolate credentials',
  { timeout: 15000 },
  async (t) => {
    const { mkdtemp, readFile, rm, stat } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const dataDir = await mkdtemp(tmpdir() + '/relay-tokens-');
    const options = {
      host: '127.0.0.1',
      port: 0,
      dataDir,
      hostToken: 'test-legacy',
      adminToken: 'test-admin',
    };
    let server = await startHubRelayServer(options);
    t.after(async () => {
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    });
    const call = async (
      suffix = '',
      method = 'GET',
      body,
      expected = 200,
      credential = options.adminToken,
    ) => {
      const response = await fetch(server.url + '/api/host-tokens' + suffix, {
        method,
        headers: auth(credential),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expected);
      return response.json();
    };
    const connect = async (credential, id, allowed = true) => {
      const ws = new WebSocket(
        server.url.replace('http:', 'ws:') + '/v1/relay/host?role=host&hostId=' + id,
        { headers: auth(credential) },
      );
      if (allowed) {
        await once(ws, 'open');
        return ws;
      }
      const [, res] = await once(ws, 'unexpected-response');
      assert.equal(res.statusCode, 401);
      res.resume();
    };
    assert.equal((await fetch(server.adminUrl + '/tokens')).status, 200);
    assert.equal((await fetch(server.url + '/api/host-tokens')).status, 401);
    await call('', 'POST', {}, 401, options.hostToken);
    await call('', 'POST', { maxHosts: 0 }, 400);
    await call('', 'POST', { expiresAt: Date.now() - 1 }, 400);
    const { id, token } = await call('', 'POST', { note: 'QA' }, 201);
    const other = await call('', 'POST', {}, 201);
    const path = '/' + id;
    await call(path, 'PATCH', { disabled: true }, 401, token);
    await call('', 'GET', undefined, 401, token);
    await connect(options.adminToken, hostId, false);
    const first = await connect(token, hostId);
    await connect(other.token, hostId, false);
    await connect(token, deviceId, false);
    const row = (await call()).tokens.find((t) => t.id === id);
    assert.equal(row.note, 'QA');
    assert.equal(row.hosts.length, 1);
    assert.equal(row.hosts[0].online, true);
    assert.equal(row.maxHosts, 1);
    assert.ok(!JSON.stringify(row).includes(token) && !('hash' in row));
    assert.ok(!JSON.stringify(server.stats()).includes(token));
    const closed = once(first, 'close');
    first.close();
    await closed;
    await server.close();
    const file = dataDir + '/host-tokens.sqlite';
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await readFile(file)).includes(token), false);
    server = await startHubRelayServer(options);
    await connect(token, deviceId, false);
    await connect(other.token, hostId, false);
    const reconnected = await connect(token, hostId);
    await call(path, 'PATCH', { maxHosts: 2 });
    const second = await connect(token, deviceId);
    await call(path, 'PATCH', { maxHosts: 1 }, 409);
    const oldClosed = once(reconnected, 'close');
    await call(path + '/unbind', 'POST', { hostId });
    await oldClosed;
    assert.equal(second.readyState, WebSocket.OPEN);
    await connect(token, hostId, false);
    const replaced = await connect(other.token, hostId);
    const currentClosed = once(second, 'close');
    await call(path + '/revoke', 'POST', {});
    await currentClosed;
    await connect(token, deviceId, false);
    await call(path, 'PATCH', { disabled: false }, 409);
    assert.equal(replaced.readyState, WebSocket.OPEN);
    await connect(options.hostToken, 'e'.repeat(24));
  },
);

test(
  'disabling or expiring a token closes live streams, renewal permits the original host',
  { timeout: 10000 },
  async (t) => {
    const { url, hostUrl, adminToken } = await setup(t);
    const admin = async (suffix, body) => {
      const res = await fetch(url + '/api/host-tokens' + suffix, {
        method: suffix ? 'PATCH' : 'POST',
        headers: auth(adminToken),
        body: JSON.stringify(body),
      });
      assert.ok(res.ok);
      return res.json();
    };
    const { id, token } = await admin('', {});
    const connect = async (allowed = true) => {
      const ws = new WebSocket(hostUrl, { headers: auth(token) });
      if (allowed) {
        await once(ws, 'open');
        return ws;
      }
      const [, res] = await once(ws, 'unexpected-response');
      assert.equal(res.statusCode, 401);
      res.resume();
    };
    const host = await connect();
    const stream = new WebSocket(
      url.replace('http:', 'ws:') + '/v1/relay/stream?hostId=' + hostId + '&deviceId=' + deviceId,
    );
    await once(stream, 'open');
    const closed = Promise.all([once(host, 'close'), once(stream, 'close')]);
    await admin('/' + id, { disabled: true });
    await closed;
    await connect(false);
    await admin('/' + id, { disabled: false });
    const restored = await connect();
    const expired = once(restored, 'close');
    await admin('/' + id, { expiresAt: Date.now() + 600 });
    await expired;
    await connect(false);
    await admin('/' + id, { expiresAt: Date.now() + 86400000 });
    await connect();
  },
);
