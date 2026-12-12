import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { desktopAccounts } from '../dev/accounts.mjs';

test('desktopAccounts session endpoint skips provider verification only when verifyProvider=0', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-desktop-accounts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const seen = [];
  let verifyStatus = 200;
  const upstream = createServer((req, res) => {
    seen.push(req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/auth/session?verifyProvider=1' && verifyStatus !== 200) {
      res.writeHead(verifyStatus);
      res.end(JSON.stringify({ code: 'unauthenticated' }));
      return;
    }
    res.end(JSON.stringify({ account: { accountId: 'acct-1', providerId: 'xhs' } }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => upstream.close());

  const accounts = desktopAccounts(
    { url: `http://127.0.0.1:${upstream.address().port}`, token: 'local-token' },
    dir,
  );
  let base = '';
  const handle = accounts.handler(
    () => base,
    () => {},
    true,
  );
  const proxy = createServer((req, res) => {
    void handle(req, res, () => res.writeHead(404).end());
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => proxy.close());
  base = `http://127.0.0.1:${proxy.address().port}`;

  const fast = await fetch(base + '/hh-account/session?verifyProvider=0');
  assert.equal(fast.status, 200);
  const fastBody = await fast.json();
  assert.equal(fastBody.session.account.accountId, 'acct-1');
  assert.deepEqual(seen, ['/v1/auth/session']);

  const verified = await fetch(base + '/hh-account/session');
  assert.equal(verified.status, 200);
  assert.deepEqual(seen, ['/v1/auth/session', '/v1/auth/session?verifyProvider=1']);

  verifyStatus = 401;
  const expired = await fetch(base + '/hh-account/session');
  assert.equal(expired.status, 200);
  assert.equal((await expired.json()).session, null);
});
