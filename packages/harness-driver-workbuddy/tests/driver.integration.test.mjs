import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHarness } from '@hi-harness/harness-adapter';

const script = fileURLToPath(new URL('./fixtures/codebuddy.mjs', import.meta.url));
const model = { id: 'deep', reasoningEffort: 'high' };
async function fixture(t, scenario = 'normal') {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-workbuddy-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return {
    cwd,
    make(login, options = {}) {
      const h = createHarness('workbuddy', {
        cwd,
        command: process.execPath,
        commandArgs: [script, cwd, scenario],
        cliVersion: '2.185.0',
        timeoutMs: 6000,
        ...options,
        ...(login && { login }),
      });
      t.after(() => h.dispose());
      return h;
    },
    methods: async () => (await readFile(join(cwd, 'methods'), 'utf8')).trim().split('\n'),
  };
}

test('waits for account models, switches effort and restores the exact native session without replaying its history', async (t) => {
  const f = await fixture(t, 'cold');
  const h = f.make();
  const info = await h.describe();
  assert.equal(info.version, '2.185.0');
  assert.equal(info.capabilities.resume, true);
  const catalog = await h.listModels();
  assert.equal(catalog.find((m) => m.isDefault).id, 'fast');
  assert.deepEqual(catalog[1].reasoningEfforts, ['low', 'high', 'enabled']);
  const s = await h.createConversation({ model, permission: 'ask' });
  assert.equal((await h.run(s.id, 'hello')).text, 'deep/high/default');
  await h.setSessionModel(s.id, { id: 'deep', reasoningEffort: 'low' });
  assert.equal((await h.run(s.id, 'effort')).text, 'deep/low/default');
  await assert.rejects(
    h.setSessionModel(s.id, { id: 'fast', reasoningEffort: 'high' }),
    /effort unavailable/,
  );
  await assert.rejects(h.setSessionModel(s.id, { id: 'missing' }), /model unavailable/);
  assert.equal((await h.run(s.id, 'rollback')).text, 'deep/low/default');
  await h.dispose();
  const next = f.make();
  const restored = await next.resumeSession(s, { model, permission: 'ask' });
  assert.equal(restored.nativeId, s.nativeId);
  assert.equal((await next.run(restored.id, 'again')).text, 'deep/high/default');
  const before = (await f.methods()).filter((m) => m === 'session/new').length;
  const loads = (await f.methods()).filter((m) => m === 'session/load').length;
  await assert.rejects(next.continueConversation('absent', { model }), /session not found/);
  assert.equal((await f.methods()).filter((m) => m === 'session/load').length, loads);
  for (const id of ['missing', 'wrong'])
    await assert.rejects(next.continueConversation(id, { model }));
  assert.equal((await f.methods()).filter((m) => m === 'session/new').length, before);
});

test('a saved Auto placeholder follows the account default while a missing explicit model is rejected', async (t) => {
  const h = (await fixture(t, 'cold')).make();
  const s = await h.createConversation({ model: { id: 'auto' } });
  assert.equal((await h.run(s.id, 'hello')).text, 'fast/enabled/default');
  await assert.rejects(h.setSessionModel(s.id, { id: 'glm-5.0-turbo' }), /model unavailable/);
  assert.equal((await h.run(s.id, 'next')).text, 'fast/enabled/default');
});

test('WorkBuddy applies the host shell in the session directory and releases it on disposal', async (t) => {
  const f = await fixture(t, 'shell');
  let disposed = 0;
  const prepared = [];
  const h = f.make(undefined, {
    env: { HH_BASE: 'configured', HH_VALUE: 'base' },
    shellEnvironment: {
      async prepare(signal, env, cwd) {
        assert.ok(signal instanceof AbortSignal);
        prepared.push([env?.HH_VALUE, cwd]);
        return { HH_SHELL_ONLY: 'prepared', HH_VALUE: 'shell' };
      },
      async dispose() {
        disposed++;
      },
    },
  });
  const previous = process.env.HH_UNRELATED_ACCOUNT;
  try {
    process.env.HH_UNRELATED_ACCOUNT = 'private';
    const s = await h.createConversation({ env: { HH_VALUE: 'session' } });
    assert.equal((await h.run(s.id, 'hello')).status, 'completed');
    assert.deepEqual(prepared.at(-1), ['session', f.cwd]);
  } finally {
    if (previous === undefined) delete process.env.HH_UNRELATED_ACCOUNT;
    else process.env.HH_UNRELATED_ACCOUNT = previous;
    await h.dispose();
  }
  assert.equal(disposed, 1);
});

test('WorkBuddy selects native permissions and falls back to default without losing host approval policy', async (t) => {
  const normal = (await fixture(t)).make();
  for (const [permission, mode] of [
    ['auto', 'auto'],
    ['full', 'fullAccess'],
  ]) {
    const s = await normal.createConversation({ permission });
    assert.equal((await normal.run(s.id, 'hello')).text, 'fast/enabled/' + mode);
  }
  const f = await fixture(t, 'default-only');
  const limited = f.make();
  const auto = await limited.createConversation({ permission: 'auto' });
  const run = limited.startRun(auto.id, 'PERMISSION');
  for await (const event of run.events())
    if (event.type === 'approval.requested')
      await limited.respondApproval(run.id, event.request.id, 'deny');
  assert.equal((await run.result).text, 'no');
  const full = await limited.createConversation({ permission: 'full' });
  assert.equal((await limited.run(full.id, 'PERMISSION')).text, 'yes');
  assert.ok(!(await f.methods()).includes('session/set_mode'));
  for (const scenario of ['no-mode-api', 'invalid-full']) {
    const legacy = (await fixture(t, scenario)).make();
    const resumed = await legacy.resumeSession(full, { permission: 'full' });
    assert.equal((await legacy.run(resumed.id, 'hello')).text, 'fast/enabled/default');
  }
  const refused = (await fixture(t, 'reject-auto')).make();
  const safe = await refused.createConversation({ permission: 'auto' });
  assert.equal((await refused.run(safe.id, 'hello')).text, 'fast/enabled/default');
});

test('WorkBuddy refuses unconfirmed downgrades and propagates authentication failures', async (t) => {
  const h = (await fixture(t, 'unsafe')).make();
  for (const permission of ['ask', 'auto'])
    await assert.rejects(h.createConversation({ permission }), /ACP request failed/);
  const auth = (await fixture(t, 'mode-auth')).make();
  await assert.rejects(auth.createConversation({ permission: 'full' }), /login required/);
});

test('restores the selected effort after a same-session config update between turns', async (t) => {
  const h = (await fixture(t)).make();
  const s = await h.createConversation({ model, permission: 'ask' });
  assert.equal((await h.run(s.id, 'LOWER_EFFORT')).text, 'deep/high/default');
  assert.equal((await h.run(s.id, 'next')).text, 'deep/high/default');
});

test('a config notification following a model reply takes precedence on the same stream', async (t) => {
  const h = (await fixture(t, 'config-after-reply')).make();
  const s = await h.createConversation({ model, permission: 'ask' });
  assert.equal((await h.run(s.id, 'first')).text, 'deep/high/default');
});

test('rejects unconfirmed or immediately reverted reasoning changes', async (t) => {
  for (const scenario of ['unconfirmed', 'effort-reverted']) {
    const h = (await fixture(t, scenario)).make();
    await assert.rejects(h.createConversation({ model }), /unconfirmed/);
  }
});
test('the host authorizes a mounted HTTP MCP tool exactly once and other native actions require separate approval', async (t) => {
  const h = (await fixture(t)).make();
  let changes = 0;
  h.mount({
    id: 'fixture',
    version: '1.0.0',
    tools: [
      {
        name: 'count',
        description: 'Count',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ changes: ++changes }),
      },
    ],
  });
  const chat = await h.createConversation({ permission: 'ask' });
  for (const input of ['PERMISSION', 'HOST']) {
    for (const decision of ['deny', 'allow']) {
      const run = h.startRun(chat.id, input, { authorizeTool: () => 'ask' });
      let approvals = 0;
      for await (const e of run.events())
        if (e.type === 'approval.requested') {
          approvals++;
          assert.equal(e.request.source === 'tool', input === 'HOST');
          await h.respondApproval(run.id, e.request.id, decision);
        }
      assert.equal(approvals, 1);
      const result = await run.result;
      assert.equal(
        result.text,
        input === 'HOST'
          ? decision === 'deny'
            ? 'blocked'
            : '{"changes":1}'
          : decision === 'deny'
            ? 'no'
            : 'yes',
      );
      assert.equal(changes, input === 'HOST' && decision === 'allow' ? 1 : 0);
    }
  }
});
test('streaming cancellation allows the next turn and errors are sanitized', async (t) => {
  const f = await fixture(t);
  const h = f.make();
  const s = await h.createConversation();
  const handle = h.startRun(s.id, 'WAIT');
  for await (const e of handle.events()) if (e.type === 'text.delta') await h.interrupt(handle.id);
  assert.equal((await handle.result).status, 'cancelled');
  assert.equal((await h.run(s.id, 'next')).status, 'completed');
  for (const [input, reason] of [
    ['QUOTA', 'model_quota_exhausted'],
    ['EXPIRED', 'model_authorization_failed'],
    ['UNAVAILABLE', 'model_request_rejected'],
    ['ENTITLEMENT', 'model_request_rejected'],
    ['THOUGHT', 'model_request_rejected'],
  ]) {
    const result = await h.run(s.id, input);
    assert.equal(result.failureReason, reason);
    assert.ok(!JSON.stringify(result).includes('private-details'));
  }
  assert.equal((await f.methods()).filter((m) => m === 'session/cancel').length, 1);
});
for (const input of ['CRASH', 'DROP'])
  test(input + ' reports uncertain outcome without replaying the prompt', async (t) => {
    const f = await fixture(t);
    const h = f.make();
    const s = await h.createConversation();
    const r = await h.run(s.id, input);
    assert.equal(r.status, 'unknown');
    assert.equal(r.failureReason, 'runtime_connection_lost');
    assert.equal((await f.methods()).filter((m) => m === 'session/prompt').length, 1);
  });
test('only explicit login can authenticate, validates the link and reuses valid credentials', async (t) => {
  const f = await fixture(t, 'login');
  assert.equal((await f.make().describe()).availability, 'unavailable');
  assert.ok(!(await f.methods()).includes('authenticate'));
  const links = [];
  const login = { onUrl: (url) => links.push(url), signal: new AbortController().signal };
  assert.equal((await f.make(login).describe()).availability, 'ready');
  assert.equal((await f.make(login).describe()).availability, 'ready');
  assert.deepEqual(links, ['https://www.workbuddy.cn/test-login']);
  assert.equal((await f.methods()).filter((m) => m === 'authenticate').length, 1);
  const unsafe = await fixture(t, 'login-unsafe');
  assert.equal((await unsafe.make(login).describe()).availability, 'unavailable');
  assert.equal(links.length, 1);
  const npm = await fixture(t, 'login-npm');
  assert.equal((await npm.make(login).describe()).availability, 'ready');
  assert.equal(links[1], 'https://copilot.tencent.com/login?platform=CLI&state=test');
  const redirect = await fixture(t, 'login-redirect');
  assert.equal((await redirect.make(login).describe()).availability, 'unavailable');
  assert.equal(links.length, 2);
});

test('checks effective permission again after native drift and rejects an empty acknowledgement', async (t) => {
  const f = await fixture(t);
  const h = f.make();
  const s = await h.createConversation({ permission: 'ask' });
  await h.run(s.id, 'DRIFT');
  assert.equal((await h.run(s.id, 'next')).text, 'fast/enabled/default');
  assert.equal((await f.methods()).filter((m) => m === 'session/set_mode').length, 1);
  const delayed = (await fixture(t, 'delayed-mode')).make();
  const auto = await delayed.createConversation({ permission: 'auto' });
  assert.equal((await delayed.run(auto.id, 'delayed')).text, 'fast/enabled/auto');
  const silent = await fixture(t, 'ignore-mode');
  await assert.rejects(silent.make().createConversation({ permission: 'ask' }), /mode unconfirmed/);
  assert.ok(!(await silent.methods()).includes('session/prompt'));
});

test('a ready catalog with Auto first tolerates a rejected model and propagates account failures', async (t) => {
  const h = (await fixture(t, 'partial')).make();
  assert.deepEqual(
    (await h.listModels()).map((m) => m.id),
    ['fast'],
  );
  const expired = (await fixture(t, 'expired-catalog')).make();
  await assert.rejects(expired.listModels(), /login required/);
});

test('uses the enabled Flash variant and its own reasoning levels across model switches', async (t) => {
  const f = await fixture(t, 'flash');
  const h = f.make();
  const models = await h.listModels();
  assert.deepEqual(
    models.map((m) => m.id),
    ['fast', 'hy4.1-flash', 'deep'],
  );
  assert.equal(models.find((m) => m.isDefault).id, 'fast');
  assert.deepEqual(models[1].reasoningEfforts, ['high', 'enabled']);
  const s = await h.createConversation({ model: { id: 'fast' } });
  const flash = { id: 'hy4.1-flash' };
  await h.setSessionModel(s.id, flash);
  assert.equal((await h.run(s.id, 'flash')).text, 'hy4.1-flash/enabled/default');
  await h.setSessionModel(s.id, { id: 'deep', reasoningEffort: 'low' });
  await assert.rejects(
    h.setSessionModel(s.id, { ...flash, reasoningEffort: 'low' }),
    /effort unavailable/,
  );
  await assert.rejects(h.setSessionModel(s.id, { id: 'hy4.1-flash-paid' }), /model unavailable/);
  assert.equal((await h.run(s.id, 'rollback')).text, 'deep/low/default');
  await h.setSessionModel(s.id, { ...flash, reasoningEffort: 'high' });
  assert.equal((await h.run(s.id, 'flash again')).text, 'hy4.1-flash/high/default');
  const fresh = await h.createConversation({ model: flash });
  assert.equal((await h.run(fresh.id, 'fresh')).text, 'hy4.1-flash/enabled/default');
  assert.equal((await f.methods()).filter((m) => m === 'session/prompt').length, 4);
});

for (const scenario of ['retry-load', 'cancel-timeout']) {
  test('cancelled session can be explicitly retried after ' + scenario, async (t) => {
    const f = await fixture(t, scenario);
    const h = f.make(undefined, { timeoutMs: 1500 });
    await assert.rejects(h.reconnect(), /Reconnect unsupported/);
    const s = await h.createConversation({ model });
    const run = h.startRun(s.id, 'WAIT');
    for await (const e of run.events()) if (e.type === 'text.delta') await h.interrupt(run.id);
    assert.equal((await run.result).status, 'cancelled');
    if (scenario === 'retry-load') {
      await assert.rejects(h.run(s.id, 'not sent'), /ACP request failed/);
      assert.equal(h.getSession(s.id).outcomeUnknown, false);
      assert.equal(await readFile(join(f.cwd, 'retried'), 'utf8'), s.nativeId);
    }
    assert.equal((await h.run(s.id, 'next')).text, 'deep/high/default');
    assert.equal((await f.methods()).filter((m) => m === 'session/prompt').length, 2);
  });
}

test('WorkBuddy session receipts reject another workspace before loading history', async (t) => {
  const f = await fixture(t);
  const h = f.make();
  const original = await h.createConversation();
  const expectedNativeSessionVersion = h.sessionVersion(original.nativeId);
  assert.ok(expectedNativeSessionVersion);
  await h.dispose();
  const other = await fixture(t);
  const next = other.make();
  await assert.rejects(
    next.continueConversation(original.nativeId, { expectedNativeSessionVersion }),
    /runtime_session_validation_unavailable/,
  );
  assert.ok(!(await other.methods()).includes('session/load'));
});
