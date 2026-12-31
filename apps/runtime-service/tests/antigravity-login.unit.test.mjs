import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import assert from 'node:assert/strict';
import { mkdir, symlink, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAntigravityLogin, loginCommand } from '../dist/install/antigravity-login.js';

async function fixture(t, responses, timeoutMs, onSignedIn = async () => {}) {
  const dir = await mkdtemp(join(tmpdir(), 'agy fixture-'));
  const file = join(dir, 'cli.cjs');
  await writeFile(
    file,
    `
    const fs = require('node:fs');
    const log = __filename + '.log';
    const calls = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log)) : [];
    const [code, message] = ${JSON.stringify(responses)}[calls.length];
    calls.push(process.argv.slice(2));
    fs.writeFileSync(log, JSON.stringify(calls));
    console.error(message);
    if(process.argv[2]==='acp' && code===0){
      let answer='';
      process.stdin.setEncoding('utf8').on('data',s=>answer+=s).on('end',()=>{
        fs.writeFileSync(log+'.answer',answer);
        if(message.includes('hang'))setInterval(()=>{},1000);
      });
    }
    process.exitCode = code;
  `,
  );
  const manager = createAntigravityLogin(
    async () => ({ command: process.execPath, args: [file] }),
    onSignedIn,
    timeoutMs,
  );
  t.after(async () => {
    await manager.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    answer: () => readFile(file + '.log.answer', 'utf8'),
    run: (action, flowId, answer, owner = 'a') =>
      manager.run(flowId ? { action, flowId, answer } : { action }, owner),
    calls: async () => JSON.parse(await readFile(file + '.log', 'utf8')),
  };
}

const missing = [1, "Error: not signed in; run 'antigravity login' to sign in"];
const ok = [0, 'sensitive account details'];
const check = ['login', '--status'];

const link =
  'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=example';
const callback = 'https://antigravity.google/oauth-callback?code=4%2Fmock&state=example';
for (const value of ['4/mock', callback])
  test(
    'single submission and automatic status check for ' + (value === callback ? 'URL' : 'code'),
    async (t) => {
      const { run, calls, answer } = await fixture(t, [missing, [0, link], ok, ok]);
      const start = run('start');
      assert.equal((await run('start')).phase, 'busy');
      const waiting = await start;
      assert.deepEqual(waiting, { phase: 'waiting', flowId: waiting.flowId, url: link });
      const id = waiting.flowId;
      for (const action of ['status', 'cancel', 'complete'])
        assert.equal((await run(action, id, value, 'other')).phase, 'failed');
      for (const bad of [
        'x y',
        'x\ny',
        'x\r',
        'x\0',
        'https://bad.invalid/?code=x',
        callback + '&code=x',
        callback.replace('4%2Fmock', ''),
        'a'.repeat(16385),
      ])
        assert.equal((await run('complete', id, bad)).phase, 'invalid');
      const done = run('complete', id, value);
      assert.equal((await run('status', id)).phase, 'verifying');
      assert.equal((await run('complete', id, value)).phase, 'failed');
      assert.deepEqual(await done, { phase: 'signedIn' });
      assert.equal(await answer(), value + '\n');
      assert.deepEqual(await run('start'), { phase: 'signedIn' });
      assert.deepEqual(await calls(), [check, ['acp', '--login'], check, check]);
    },
  );

test('a stale callback cannot consume the current sign-in', async (t) => {
  const { run, answer, calls } = await fixture(t, [missing, [0, link], ok]);
  const waiting = await run('start');
  for (const state of [
    '&state=B',
    '',
    '&state=',
    '&state=example&state=B',
    '&state=example&state=example',
  ]) {
    assert.deepEqual(
      await run('complete', waiting.flowId, callback.replace('&state=example', state)),
      {
        phase: 'invalid',
        reason: 'state',
      },
    );
    assert.deepEqual(await run('status', waiting.flowId), waiting);
    assert.deepEqual(await calls(), [check, ['acp', '--login']]);
    await assert.rejects(answer(), { code: 'ENOENT' });
  }
  assert.deepEqual(await run('complete', waiting.flowId, callback), { phase: 'signedIn' });
  assert.equal(await answer(), callback + '\n');
});

test('status distinguishes explicit authentication failures from transport and unknown errors', async (t) => {
  const { run } = await fixture(t, [
    missing,
    [1, 'Access token expired'],
    [1, 'network timeout: not signed in'],
    [1, 'service unavailable'],
    [1, 'unknown flag'],
    [2, 'authentication required'],
    ok,
  ]);
  for (const state of [
    'required',
    'required',
    'unverified',
    'unverified',
    'unverified',
    'unverified',
    'signedIn',
  ])
    assert.deepEqual(await run('check'), { phase: state });
});

test('rejects untrusted links and malformed callback fields', async () => {
  const { agyLoginLink } = await import('../../../packages/contracts/dist/index.js');
  for (const bad of [
    link.replace('accounts', 'fake'),
    link.replace('accounts', 'user@accounts'),
    link + '#x',
    link + '&state=y',
    link.replace('example', '%00'),
    link.replace('v2', 'v1'),
    link.replace('antigravity', 'bad'),
    link.replace('code', 'token'),
    link.replace('example', 'a'.repeat(513)),
  ])
    assert.equal(agyLoginLink(bad), null);
  assert.equal(agyLoginLink(link.replace('v2/', '')), link.replace('v2/', ''));
});
test('duplicate links, early exits and uncertain rechecks', async (t) => {
  const { run } = await fixture(t, [
    missing,
    [0, link + '\n' + link + '2'],
    missing,
    [1, 'private error'],
    missing,
    [0, link],
    [1, 'TLS failure'],
  ]);
  const first = await run('start');
  assert.equal((await run('complete', first.flowId, 'mock')).phase, 'failed');
  assert.equal((await run('start')).phase, 'failed');
  const next = await run('start');
  assert.equal((await run('complete', next.flowId, 'mock')).phase, 'unverified');
});
test('expiry releases host and cancel interrupts verification', async (t) => {
  const timeout = process.platform === 'win32' ? 10000 : 1200;
  const { run } = await fixture(t, [missing, [0, link], missing, [0, 'hang\n' + link]], timeout);
  const first = await run('start');
  await new Promise((resolve) => setTimeout(resolve, timeout + 100));
  assert.equal((await run('status', first.flowId)).phase, 'expired');
  const next = await run('start');
  const done = run('complete', next.flowId, 'mock');
  assert.equal((await run('cancel', next.flowId)).phase, 'cancelled');
  assert.equal((await done).phase, 'cancelled');
  assert.equal(
    loginCommand({ command: 'a b/agy', args: [] }),
    (process.platform === 'win32' ? '& ' : '') + "'a b/agy' acp --login",
  );
});
test('only a bounded regular Gemini override can be deleted', async (t) => {
  const { clearStaleAntigravityKey: clear } = await import(
    '../dist/install/antigravity-auth-state.js'
  );
  const home = await mkdtemp(join(tmpdir(), 'agy-state-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, '.gemini', 'antigravity-cli', 'cache');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'acp-auth-state.json');
  const key = JSON.stringify({ methodId: 'gemini-api-key' });
  for (const value of [
    '{',
    key + ' '.repeat(4096),
    JSON.stringify({ methodId: 'agent-platform' }),
  ]) {
    await writeFile(file, value);
    await clear(home);
    assert.equal(await readFile(file, 'utf8'), value);
  }
  await writeFile(file, key);
  await clear(home);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  if (process.platform !== 'win32') {
    await writeFile(file + '.other', key);
    await symlink(file + '.other', file);
    await clear(home);
    assert.equal(await readFile(file, 'utf8'), key);
  }
});
test('proxy, rate limit and mixed diagnostics never start login', async (t) => {
  const { run, calls } = await fixture(t, [
    [1, '407 Proxy Authentication Required'],
    [1, '429 Too Many Requests'],
    [1, 'not signed in\nTLS handshake failed'],
  ]);
  for (let i = 0; i < 3; i++) assert.deepEqual(await run('start'), { phase: 'unverified' });
  assert.deepEqual(await calls(), [check, check, check]);
});

test('closing while discovering the CLI prevents new work', async () => {
  let discoveries = 0;
  const manager = createAntigravityLogin(
    async () => {
      discoveries++;
      return { command: process.execPath, args: ['-e', 'process.exit(0)', '--'] };
    },
    async () => {},
  );
  const pending = manager.run({ action: 'check' }, 'a');
  await manager.dispose();
  assert.deepEqual(await pending, { phase: 'unverified' });
  assert.deepEqual(await manager.run({ action: 'start' }, 'a'), { phase: 'unverified' });
  assert.equal(discoveries, 1);
});

test('expiry and disposal interrupt stalled discovery', async () => {
  const manager = createAntigravityLogin(
    () => new Promise(() => {}),
    async () => {},
    25,
  );
  assert.equal((await manager.run({ action: 'start' }, 'owner')).phase, 'expired');
  const pending = manager.run({ action: 'start' }, 'owner');
  await manager.dispose();
  assert.equal((await pending).phase, 'unverified');
});
test('manual sign-in reconciles and late cancellation cannot undo confirmed credentials', async (t) => {
  let release, entered;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const committed = new Promise((resolve) => {
    entered = resolve;
  });
  let count = 0;
  const { run } = await fixture(t, [ok, missing, [0, link], ok], 5000, async () => {
    if (++count === 2) {
      entered();
      await gate;
    }
  });
  assert.equal((await run('check')).phase, 'signedIn');
  assert.equal(count, 1);
  const { flowId } = await run('start');
  const done = run('complete', flowId, 'demo');
  await committed;
  const cancel = run('cancel', flowId);
  release();
  assert.equal((await done).phase, 'signedIn');
  assert.equal((await cancel).phase, 'signedIn');
});

test(
  'cancel closes inherited pipes and terminates an owned process group',
  { timeout: 30000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'agy-group-'));
    const script = join(home, 'wrapper.cjs');
    await writeFile(
      script,
      `
 if(process.argv[2]==='login'){console.error('not signed in');process.exitCode=1}
 else {
 const worker=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:'inherit'});
 require('node:fs').writeFileSync(__filename+'.pid',String(worker.pid));
 worker.unref();
 console.log('${link}');
 }`,
    );
    const manager = createAntigravityLogin(
      async () => ({ command: process.execPath, args: [script] }),
      async () => {},
    );
    t.after(async () => {
      await manager.dispose();
      await rm(home, { recursive: true, force: true });
    });
    const { flowId } = await manager.run({ action: 'start' }, 'owner');
    const pid = Number(await readFile(script + '.pid', 'utf8'));
    // Allow the shim to exit, leaving an inherited pipe held only by its worker.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal((await manager.run({ action: 'cancel', flowId }, 'owner')).phase, 'cancelled');
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal(error.code, 'ESRCH');
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.fail('descendant still alive');
  },
);

test('Windows supervisor distinguishes an absent process from termination failure', async () => {
  const { stopWindowsLogin } = await import('../dist/install/antigravity-windows.js');
  const supervisor = {
    exitCode: null,
    signalCode: null,
    kill() {
      throw Object.assign(Error(), { code: this.code });
    },
  };
  assert.equal(stopWindowsLogin({ ...supervisor, code: 'ESRCH' }), true);
  assert.equal(stopWindowsLogin({ ...supervisor, code: 'EPERM' }), false);
  assert.equal(stopWindowsLogin({ ...supervisor, exitCode: 0 }), true);
  assert.equal(stopWindowsLogin({ ...supervisor, kill: () => false }), true);
});

for (const action of ['cancel', 'expire', 'dispose', 'denied']) {
  test(
    'Windows ' + action + ' terminates the job after shim exit and waits for worker pipes',
    { timeout: 10000 },
    async () => {
      const killed = Promise.withResolvers();
      let supervisor;
      let shimExited = false;
      let launches = 0;
      const manager = createAntigravityLogin(
        async () => ({ command: 'fixture', args: [] }),
        async () => {},
        action === 'expire' ? 500 : 5000,
        (command, argv) => {
          launches++;
          const child = Object.assign(new EventEmitter(), {
            exitCode: null,
            signalCode: null,
            stdin: new PassThrough(),
            stdout: new PassThrough(),
            stderr: new PassThrough(),
            kill(signal) {
              killed.resolve(signal);
              if (action === 'denied') throw Object.assign(Error(), { code: 'EPERM' });
              child.signalCode = signal;
              child.emit('exit', null, signal);
              return true;
            },
          });
          queueMicrotask(() => {
            if (argv[0] === 'login') {
              child.stderr.write('not signed in');
              child.emit('close', 1);
            } else {
              // The shim inside the job has exited; only the supervisor and
              // a worker inheriting the pipes remain.
              supervisor = child;
              shimExited = true;
              child.stdout.write(link + '\n');
            }
          });
          return child;
        },
      );
      const run = (action) => manager.run({ action }, 'owner');
      const { flowId } = await run('start');
      assert.equal(shimExited, true);
      const done =
        action === 'dispose'
          ? manager.dispose()
          : action === 'cancel' || action === 'denied'
            ? manager.run({ action: 'cancel', flowId }, 'owner')
            : undefined;
      assert.equal(await killed.promise, 'SIGKILL');
      assert.equal((await run('start')).phase, action === 'dispose' ? 'unverified' : 'busy');
      assert.equal(launches, 2);
      assert.equal(supervisor.stdin.writableEnded, true);
      assert.equal(supervisor.stdout.destroyed, false);
      if (action === 'denied') {
        assert.equal((await done).phase, 'failed');
        assert.equal((await run('start')).phase, 'busy');
      }
      supervisor.stdout.end();
      supervisor.emit('close', null);
      await new Promise((resolve) => setImmediate(resolve));
      await done;
      if (action !== 'dispose') {
        assert.equal(
          (await manager.run({ action: 'status', flowId }, 'owner')).phase,
          action === 'cancel' ? 'cancelled' : action === 'denied' ? 'failed' : 'expired',
        );
        assert.equal((await run('check')).phase, 'required');
      }
      await manager.dispose();
    },
  );
}

test('remote setup can inspect the CLI without reconciling credentials or resetting workers', async (t) => {
  let changes = 0;
  const { run } = await fixture(t, [missing, ok], 5000, async () => {
    changes++;
  });
  assert.equal((await run('inspect')).phase, 'required');
  assert.equal((await run('inspect')).phase, 'signedIn');
  assert.equal(changes, 0);
});
