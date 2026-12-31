import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopAccounts } from '../dev/accounts.mjs';

test('desktopAccounts forwards direct-access and device routes with X-HH-Host-Credential only when owned', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-desktop-direct-proxy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const seen = [];
  const upstream = createServer((req, res) => {
    seen.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      hostCred: req.headers['x-hh-host-credential'],
    });
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({ ok: true, account: { accountId: 'acct-1', kind: 'registered' }, items: [] }),
    );
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());

  async function mountProxy(options, installedHost) {
    const accounts = desktopAccounts(
      { url: `http://127.0.0.1:${upstream.address().port}`, token: 'local-host-secret-token' },
      dir,
      options,
    );
    let base = '';
    const handle = accounts.handler(
      () => base,
      () => {},
      installedHost,
    );
    const proxy = createServer((req, res) => {
      void handle(req, res, () => res.writeHead(404).end());
    });
    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    t.after(() => proxy.close());
    base = `http://127.0.0.1:${proxy.address().port}`;
    const sessionRes = await fetch(base + '/hh-account/session?verifyProvider=0');
    const session = await sessionRes.json();
    return { base, identity: session.revision };
  }

  // 1. Installed owned host attaches X-HH-Host-Credential only for management routes.
  const owned = await mountProxy({ ownsManagementTarget: true }, true);
  seen.length = 0;

  for (const [method, path] of [
    ['GET', '/v1/direct-access/status'],
    ['POST', '/v1/direct-access/settings'],
    ['GET', '/v1/devices'],
    ['POST', '/v1/devices/pairing'],
    ['POST', '/v1/devices/pairing/clear'],
    ['POST', '/v1/devices/dev_123-abc/revoke'],
    ['POST', '/v1/devices/dev_123-abc/rename'],
  ]) {
    const res = await fetch(owned.base + '/hh-api' + path, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-hh-identity': owned.identity,
      },
      ...(method === 'POST' ? { body: JSON.stringify({}) } : {}),
    });
    assert.equal(res.status, 200, `${method} ${path} failed`);
  }
  assert.equal(seen.length, 7);
  for (const call of seen) {
    assert.equal(call.hostCred, 'local-host-secret-token', `missing host cred on ${call.url}`);
  }

  for (const path of [
    '/v1/chat/references/projects',
    '/v1/plugins/other/http/pair-invite',
    '/v1/plugins/hub-connector/http/pair-invite',
    '/v1/plugins/direct-lan-connector/http/revoke',
    '/v1/plugins/hub-connector/http/unrelated',
  ]) {
    const result = await fetch(owned.base + '/hh-api' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hh-identity': owned.identity },
      body: '{}',
    });
    assert.equal(result.status, 200);
    assert.equal(seen.at(-1).hostCred, undefined);
  }

  // Disallowed device route must be blocked with 403.
  const badRes = await fetch(owned.base + '/hh-api/v1/devices/bad/extra/revoke', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hh-identity': owned.identity },
    body: JSON.stringify({}),
  });
  assert.equal(badRes.status, 403);

  // 2. Installed non-owned host MUST NOT attach X-HH-Host-Credential.
  const unowned = await mountProxy({ ownsManagementTarget: false }, true);
  seen.length = 0;
  const unownedRes = await fetch(unowned.base + '/hh-api/v1/devices/pairing', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hh-identity': unowned.identity },
    body: JSON.stringify({}),
  });
  assert.equal(unownedRes.status, 200);
  assert.equal(seen[0].hostCred, undefined);
});
