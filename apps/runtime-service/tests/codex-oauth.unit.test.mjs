import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile, readFile, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexAuthorization, codexAuthorizationCode } from '@hi-harness/contracts';
import { createCodexRemoteLogin } from '../dist/install/codex-remote-login.js';
import { exchangeFailure } from '../dist/install/codex-oauth-login.js';

const callback = 'http://localhost:1455/auth/callback';
const url =
  'https://auth.openai.com/oauth/authorize?response_type=code&code_challenge_method=S256&code_challenge=fixture&state=expected&redirect_uri=' +
  encodeURIComponent(callback);
test('only OpenAI PKCE and the exact CLI callback are accepted', () => {
  assert.deepEqual(codexAuthorization(url), { port: 1455, state: 'expected' });
  for (const other of [
    url + '&state=expected',
    url.replace('openai.com', 'openai.com.evil'),
    url.replace('localhost', 'example.org'),
    url.replace('1455', '8080'),
    url.replace('S256', 'plain'),
    url.replace('state=expected', 'state='),
  ])
    assert.equal(codexAuthorization(other), undefined);
  const good = callback + '?code=fixture&state=expected';
  for (const input of ['fixture', 'code=fixture', good, good.replace('localhost', '127.0.0.1')])
    assert.deepEqual(codexAuthorizationCode(input, 'expected'), { code: 'fixture' });
  for (const input of [
    '',
    good + '&code=x',
    good + '&state=expected',
    good.replace('expected', 'wrong'),
    good.split('&')[0],
    good.replace('localhost', 'localhost@evil'),
    good.replace('1455', '1456'),
    good.replace('localhost', '127.1'),
    good.replace('callback', 'other'),
    'code=x&state=y',
    '//example.org',
  ])
    assert.ok(codexAuthorizationCode(input, 'expected').reason);
});
test('token errors expose only categories', () => {
  for (const [raw, expected] of [
    ['401 Unauthorized', 'code'],
    ['403 Forbidden', 'denied'],
    ['429', 'rate'],
    ['error sending request', 'network'],
    ['unknown', 'exchange'],
  ])
    assert.equal(exchangeFailure(raw), expected);
});
test('host lock, ownership, retry, fixed callback and CLI exit verification', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'codex-oauth-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const script = join(home, 'login.cjs');
  await writeFile(
    script,
    `const server=require('node:http').createServer((req,res)=>{
 if(req.url==='/auth/callback?code=fixture&state=expected'){
 res.writeHead(302,{Location:'http://example.invalid/never'});res.end();return;
 }
 res.end('ok',()=>process.exit(req.url==='/success'?0:1));
 }).listen(1455,'127.0.0.1',()=>console.error(${JSON.stringify(url)}));`,
  );
  let verified = false;
  const m = createCodexRemoteLogin({
    discover: async () => ({ command: process.execPath, args: [script], version: 'test' }),
    codexHome: () => home,
    checkLoginStatus: async () => (verified ? 'chatgpt' : 'signedOut'),
    invalidate: async () => {
      verified = true;
    },
  });
  t.after(() => m.dispose());
  const start = () => m.oauth({ action: 'start' }, 'a');
  const busy = createServer();
  await new Promise((resolve, reject) =>
    busy.once('error', reject).listen(1455, '127.0.0.1', resolve),
  );
  try {
    assert.equal((await start()).error, 'codex_oauth_port_busy');
  } finally {
    busy.close();
  }
  const pending = start();
  assert.equal((await start()).error, 'busy');
  await assert.rejects(m.logout(), /codex_oauth_busy/);
  const first = await pending;
  assert.equal(first.phase, 'waiting', first.error);
  const { flowId } = first;
  const other = createCodexRemoteLogin({
    discover: async () => undefined,
    codexHome: () => home,
  });
  assert.equal((await other.oauth({ action: 'start' }, 'b')).error, 'busy');
  await other.dispose();
  const cancel = { action: 'cancel', flowId };
  assert.equal((await m.oauth(cancel, 'b')).error, 'expired');
  assert.equal((await m.oauth(cancel, 'a')).phase, 'cancelled');
  const waiting = await m.oauth({ action: 'start' }, 'a', home, 'A');
  assert.equal(waiting.phase, 'waiting');
  const stop = { action: 'cancel', flowId: waiting.flowId };
  const finish = { action: 'complete', flowId: waiting.flowId, answer: 'fixture' };
  const nextHome = join(home, 'B');
  assert.equal((await m.oauth(stop, 'b', nextHome, 'B')).error, 'expired');
  assert.equal((await m.oauth(finish, 'a', home, 'B')).error, 'expired');
  assert.equal((await m.oauth(finish, 'a', nextHome, 'A')).error, 'expired');
  assert.equal((await m.oauth(stop, 'a', nextHome, 'B')).phase, 'cancelled');
  const second = await start();
  assert.equal(second.phase, 'waiting');
  const complete = (answer) => m.oauth({ action: 'complete', flowId: second.flowId, answer }, 'a');
  assert.equal((await complete(callback + '?state=wrong&code=fixture')).phase, 'invalid');
  assert.equal((await complete('fixture')).phase, 'signedIn');
  assert.ok(verified);
  const again = await start();
  assert.equal(again.phase, 'waiting');
  assert.equal(
    (
      await m.oauth(
        {
          action: 'complete',
          flowId: again.flowId,
          answer: callback + '?code=fixture&state=expected',
        },
        'a',
      )
    ).phase,
    'signedIn',
  );
});

test(
  'profile commands, arguments and homes stay paired across account operations',
  { skip: process.platform === 'win32' },
  async (t) => {
    const { createHarnessInstallations } = await import('../dist/install/harness-tools.js');
    const root = await mkdtemp(join(tmpdir(), 'codex-profile-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const installs = createHarnessInstallations(root, root);
    const manager = createCodexRemoteLogin({
      discover: async () => assert.fail('unexpected global discovery'),
    });
    t.after(() => manager.dispose());
    const script = join(root, 'cli.cjs');
    await writeFile(
      script,
      `const fs=require('node:fs'),path=require('node:path');
const home=process.env.CODEX_HOME;
if(path.basename(home)!==process.argv[2]||path.dirname(process.argv0)!==home)process.exit(2);
const action=process.argv.slice(3).join(' ');
fs.appendFileSync(path.join(home,'calls'),action+'\\n');
if(action==='login status'){console.error('Not logged in');process.exit(1)}
if(action==='login')require('node:http').createServer().listen(1455,'127.0.0.1',()=>console.error(${JSON.stringify(url)}));`,
    );
    for (const id of ['A', 'B']) {
      const home = join(root, id);
      await mkdir(home);
      const command = join(home, 'node');
      await symlink(process.execPath, command);
      await symlink(script, join(home, 'wrapper.cjs'));
      const cli = { command, commandArgs: ['./wrapper.cjs', id], cwd: home };
      const status = await installs.codexStatus(true, home, cli);
      assert.equal(status.runningPath, command);
      assert.equal(status.loginStatus, 'signedOut');
      const flow = await manager.oauth({ action: 'start' }, 'owner', home, id, cli);
      assert.equal(flow.phase, 'waiting');
      assert.equal(
        (await manager.oauth({ action: 'cancel', flowId: flow.flowId }, 'owner')).phase,
        'cancelled',
      );
      await manager.logout(home, cli);
      assert.equal(
        await readFile(join(home, 'calls'), 'utf8'),
        'login status\nlogin\nlogout\nlogin status\n',
      );
    }
  },
);

test('unresolved relative commands cannot fall back to an executable on PATH', async () => {
  const { codexAccountEntry } = await import('../dist/install/codex-entry.js');
  assert.equal(
    await codexAccountEntry(
      { command: './node', searchPath: join(process.execPath, '..') },
      async () => assert.fail('unexpected discovery'),
    ),
    undefined,
  );
});

test('Codex Windows job includes startup, user wait, exchange and cleanup', async () => {
  const { codexJobLifetimeMs } = await import('../dist/install/codex-oauth-login.js');
  assert.equal(codexJobLifetimeMs(900_000), 955_000);
  assert.equal(codexJobLifetimeMs(500), 55_500);
});

test('dispose waits for an active logout and stops its CLI', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'codex-dispose-'));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const script = join(home, 'logout.cjs');
  const marker = join(home, 'started');
  await writeFile(
    script,
    `
    if (process.argv[2] !== 'logout') process.exit(1);
    require('node:fs').writeFileSync('started', String(process.pid));
    setTimeout(() => process.exit(1), 30000);
  `,
  );
  const manager = createCodexRemoteLogin({ discover: async () => undefined });
  t.after(() => manager.dispose());
  const logout = assert.rejects(
    manager.logout(home, {
      command: process.execPath,
      commandArgs: [script],
      cwd: home,
    }),
    { name: 'AbortError' },
  );
  const pid = await t.waitFor(
    async () => {
      const value = Number(await readFile(marker, 'utf8'));
      assert.ok(value > 0);
      return value;
    },
    { timeout: 10000 },
  );
  await manager.dispose();
  await logout;
  await t.waitFor(() => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }));
});

test(
  'an exited wrapper cannot hold an account probe open through inherited pipes',
  { skip: process.platform === 'win32', timeout: 3000 },
  async () => {
    const { runCodexAccountCommand } = await import('../dist/install/codex-entry.js');
    const script = `
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},4000)'],
        {detached:true, stdio:'inherit'}).unref();
    `;
    const result = await runCodexAccountCommand(
      process.execPath,
      ['-e', script],
      {},
      undefined,
      500,
    );
    assert.equal(result.code, null);
  },
);

test(
  'inherited login pipes cannot delay cancel, expiry or disposal',
  { skip: process.platform === 'win32' },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'codex-pipes-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const script = join(home, 'wrapper.cjs');
    await writeFile(
      script,
      `
require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},3500)'],{detached:true,stdio:'inherit'}).unref();
console.error(${JSON.stringify(url)});
setInterval(()=>{},1000);
`,
    );
    const manager = createCodexRemoteLogin({
      discover: async () => ({ command: process.execPath, args: [script], version: 'test' }),
      codexHome: () => home,
      authTtlMs: 400,
    });
    t.after(() => manager.dispose());
    const start = async () => {
      const result = await manager.oauth({ action: 'start' }, 'owner');
      assert.equal(result.phase, 'waiting');
      return result.flowId;
    };
    const flowId = await start();
    const before = Date.now();
    assert.equal((await manager.oauth({ action: 'cancel', flowId }, 'owner')).phase, 'cancelled');
    assert.ok(Date.now() - before < 2000);
    await start();
    await new Promise((resolve) => setTimeout(resolve, 900));
    await start();
    const end = Date.now();
    await manager.dispose();
    assert.ok(Date.now() - end < 2000);
  },
);
