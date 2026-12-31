import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHarness } from '@hi-harness/harness-adapter';
import { ClaudeCodeDriver } from '@hi-harness/harness-driver-claude-code';
import { ClaudeCodeClient } from '../dist/adapters/protocol.js';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'mock-claude.mjs');

const root = await mkdtemp(join(tmpdir(), 'hh-claude-code-test-'));
// On Windows, release the mock CLI processes before removing their working directories.
after(() => rm(root, { recursive: true, force: true }));

function makeWorkspace() {
  return mkdtemp(join(root, 'session-'));
}

function makeHarness(cwd, extra = {}) {
  return createHarness('claude-code', {
    cwd,
    command: process.execPath,
    commandArgs: [fixture],
    ...extra,
  });
}

test('JSONL references keep completed turns while the CLI appends the last record', async (t) => {
  const cwd = await makeWorkspace();
  const project = join(cwd, 'projects', 'example');
  await mkdir(project, { recursive: true });
  const harness = makeHarness(cwd, { historyOnly: true, env: { CLAUDE_CONFIG_DIR: cwd } });
  t.after(() => harness.dispose());
  const path = join(project, 'live.jsonl');
  const log =
    JSON.stringify({ type: 'user', message: { content: 'Question' } }) +
    '\n' +
    JSON.stringify({ type: 'assistant', message: { content: 'Answer' } }) +
    '\n';
  const last = JSON.stringify({ type: 'user', message: { content: 'Follow-up' } });
  await writeFile(path, log + last.slice(0, -3));
  await writeFile(join(project, 'broken.jsonl'), log + last.slice(0, -3) + '\n');

  const page = await harness.searchReferences();
  assert.deepEqual(
    page.items.map((item) => item.id),
    ['live'],
  );
  const before = await harness.readReference('live');
  assert.equal(before.content, '用户：\nQuestion\n\n助手：\nAnswer');
  await appendFile(path, last.slice(-3));
  assert.equal(
    (await harness.readReference('live')).content,
    before.content + '\n\n用户：\nFollow-up',
  );
});

async function openSession(t, timeoutMs = 10_000) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
  });
  function exit(signal = null) {
    child.exitCode = signal ? null : 0;
    child.signalCode = signal;
    child.emit('exit', child.exitCode, signal);
  }
  const client = new ClaudeCodeClient(child);
  t.mock.method(ClaudeCodeClient, 'start', async ({ onControlRequest }) => {
    client.onControlRequest = onControlRequest;
    return { client, info: {} };
  });
  const driver = new ClaudeCodeDriver({ cwd: process.cwd(), timeoutMs });
  t.after(() => driver.dispose());
  const id = await driver.create({ tools: [{ name: 'edit', inputSchema: {} }] });
  return { child, client, driver, id, exit };
}

async function startTurn(t, timeoutMs, execution, callTool = async () => null) {
  const session = await openSession(t, timeoutMs);
  const controller = new AbortController();
  const sent = once(session.child.stdin, 'data');
  const turn = session.driver.run(session.id, 'Hello', callTool, controller.signal, execution);
  await sent;
  return { ...session, turn, controller };
}

const reply = JSON.stringify({ type: 'result', subtype: 'success', result: '中文答复' }) + '\n';

for (const phase of ['before the first turn', 'between turns']) {
  test('Claude Code releases inherited pipes after exit ' + phase, async (t) => {
    const { child, driver, id, exit } = await openSession(t);
    if (phase === 'between turns') {
      const sent = once(child.stdin, 'data');
      const turn = driver.run(id, 'Hello', async () => null);
      await sent;
      child.stdout.write(reply);
      assert.equal((await turn).status, 'completed');
    }

    // A helper keeps the output descriptors open. The CLI never emits close.
    exit();
    await delay(0);
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      assert.equal(stream.destroyed, true);
    }
  });
}

test('Claude Code keeps the first complete result before EOF', { timeout: 1000 }, async (t) => {
  const { child, turn, exit, controller } = await startTurn(t);
  child.stdout.write(reply);
  controller.abort();
  const result = await turn;
  exit();
  child.stdout.end();
  child.emit('close', 0, null);
  assert.equal(result.status, 'completed');
  assert.equal(result.text, '中文答复');
});

test(
  'Claude Code accepts a result read more than 1.5 s after exit',
  { timeout: 5000 },
  async (t) => {
    const { child, client, turn, exit } = await startTurn(t);
    exit();
    await assert.rejects(client.request('interrupt'), /closed/);
    await delay(1800);
    child.stdout.write(reply);
    const result = await turn;
    assert.equal(result.status, 'completed');
    assert.equal(result.text, '中文答复');
  },
);

test('Claude Code drains stdout after signal termination but rejects new writes', async (t) => {
  const { child, client, turn, exit } = await startTurn(t);
  exit('SIGTERM');
  child.stdin.emit('error', new Error('late write'));
  assert.throws(() => client.sendUserMessage('again'), /closed/);
  child.stdout.end(reply);
  child.emit('close', null, 'SIGTERM');
  assert.equal((await turn).status, 'completed');
});

for (const boundary of ['stdout end', 'child close']) {
  test('Claude Code reports missing result on ' + boundary, { timeout: 1000 }, async (t) => {
    const { child, turn, exit } = await startTurn(t);
    child.stderr.write('simulated crash');
    exit();
    if (boundary === 'stdout end') child.stdout.end();
    else child.emit('close', 0, null);
    const result = await turn;
    assert.equal(result.status, 'unknown');
    assert.equal(result.failureReason, 'runtime_connection_lost');
    assert.match(result.failureDetails, /simulated crash/);
  });
}

const requests = [
  { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'bash' },
  {
    subtype: 'can_use_tool',
    tool_name: 'AskUserQuestion',
    input: { questions: [{ question: 'Color?' }] },
  },
  {
    subtype: 'mcp_message',
    server_name: 'hh',
    message: { id: 1, method: 'tools/call', params: { name: 'edit' } },
  },
]
  .map(
    (request, i) =>
      JSON.stringify({ type: 'control_request', request_id: 'r' + i, request }) + '\n',
  )
  .join('');

for (const timing of ['before exit', 'after exit']) {
  test('Claude Code handles control requests read ' + timing, { timeout: 1000 }, async (t) => {
    const calls = [];
    const expired = [];
    const pending = new Promise(() => {});
    let beforeExecute;
    const execution = {
      admitted() {},
      started() {},
      emit() {},
      async approve({ id }) {
        calls.push(id);
        return pending;
      },
      async requestUserInput({ id }) {
        calls.push(id);
        return pending;
      },
      expireApproval(id) {
        expired.push(id);
      },
      expireUserInput(id) {
        expired.push(id);
      },
    };
    const { child, turn, exit } = await startTurn(
      t,
      100,
      execution,
      async (name, args, id, check) => {
        calls.push(name);
        beforeExecute = check;
        return pending;
      },
    );
    if (timing === 'before exit') {
      child.stdout.write(requests);
      assert.deepEqual(calls, ['bash', 'r1', 'edit']);
      exit();
      assert.deepEqual([...expired], ['bash', 'r1']);
      assert.throws(() => beforeExecute(), /closed/);
      const result = await turn;
      assert.equal(result.status, 'unknown');
      assert.equal(result.failureReason, 'runtime_timeout');
      assert.deepEqual(expired, ['bash', 'r1']);
    } else {
      exit();
      child.stdout.write(requests + reply);
      const result = await turn;
      assert.deepEqual(calls, []);
      assert.equal(result.status, 'completed');
      assert.equal(result.text, '中文答复');
    }
  });
}

for (const timing of ['before response', 'after response', 'without response']) {
  test(
    'Claude Code never starts an unsent turn on setup exit ' + timing,
    { timeout: 1000 },
    async (t) => {
      const { child, driver, id, exit } = await openSession(t);
      driver.setModel(id, { id: 'opus' });
      const events = [];
      const writes = [];
      child.stdin.on('data', (chunk) => writes.push(JSON.parse(chunk)));
      const turn = driver.run(id, 'Hello', async () => null, undefined, {
        admitted() {
          events.push('admitted');
        },
        started() {
          events.push('started');
        },
      });
      assert.equal(writes[0].request.subtype, 'set_model');
      const response =
        JSON.stringify({
          type: 'control_response',
          response: { request_id: writes[0].request_id, subtype: 'success', response: {} },
        }) + '\n';
      if (timing === 'after response') child.stdout.write(response);
      exit();
      if (timing === 'before response') child.stdout.write(response);
      const result = await turn;
      assert.deepEqual(events, []);
      assert.equal(writes.length, 1);
      assert.equal(result.status, 'failed');
      assert.equal(result.failureReason, 'runtime_connection_lost');
    },
  );
}

test('Claude Code waits for exit after SIGKILL before releasing pipes', async (t) => {
  const { child, driver, exit } = await openSession(t);
  const signals = [];
  child.kill = (signal) => signals.push(signal);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const disposed = driver.dispose();
  await new Promise(setImmediate);
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    t.mock.timers.tick(1500);
    await new Promise(setImmediate);
    assert.equal(signals.at(-1), signal);
  }
  assert.equal(child.stdout.destroyed, false);
  exit('SIGKILL');
  await disposed;
  assert.equal(child.stdout.destroyed, true);
});

for (const action of ['idle timeout', 'cancel', 'interrupt', 'dispose', 'exit during cancel']) {
  test('Claude Code with stdout held open after exit: ' + action, { timeout: 1000 }, async (t) => {
    let runId;
    const { turn, exit, driver, controller, id } = await startTurn(
      t,
      action === 'idle timeout' ? 100 : 10_000,
      {
        admitted() {},
        started(value) {
          runId = value;
        },
      },
    );
    if (action === 'exit during cancel') controller.abort();
    exit();
    if (action === 'cancel') controller.abort();
    if (action === 'interrupt') await driver.interrupt(id, runId);
    if (action === 'dispose') await driver.dispose();
    const result = await turn;
    if (action === 'cancel' || action === 'interrupt' || action === 'exit during cancel') {
      assert.equal(result.status, 'cancelled');
    } else {
      assert.equal(result.status, 'unknown');
      assert.equal(
        result.failureReason,
        action === 'dispose' ? 'runtime_connection_lost' : 'runtime_timeout',
      );
    }
  });
}

for (const failure of ['stdout end', 'stdin error', 'stdout error']) {
  test('Claude Code stops a live child on ' + failure, { timeout: 1000 }, async (t) => {
    const { child, turn, exit } = await startTurn(t);
    child.stdin.once('finish', () => exit());
    child.stderr.write('fixture diagnostic');
    if (failure === 'stdout end') child.stdout.end();
    else if (failure === 'stdin error') child.stdin.emit('error', new Error('write failed'));
    else child.stdout.destroy(new Error('read failed'));
    const result = await turn;
    assert.equal(result.status, 'unknown');
    assert.equal(result.failureReason, 'runtime_connection_lost');
    assert.match(result.failureDetails, /fixture diagnostic/);
    assert.equal(child.exitCode, 0);
  });
}

test('Claude Code driver reports ready state, capabilities, and native model catalog with efforts', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const info = await sdk.describe();
  assert.equal(info.name, 'claude-code');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '2.1.337');
  assert.equal(info.capabilities.tools, true);
  assert.equal(info.capabilities.resume, true);
  assert.equal(info.capabilities.interrupt, true);
  assert.equal(info.capabilities.nativeApprovals, 'run');
  assert.equal(info.capabilities.imageInput, true);

  const actions = await sdk.describeActions();
  assert.equal(actions.actions.createConversation.available, true);
  assert.equal(actions.actions.continueConversation.available, true);
  assert.equal(actions.actions.forkConversation.available, true);
  assert.equal(actions.actions.searchHistory.available, false);

  const models = await sdk.listModels();
  assert.equal(models.length, 3);
  assert.equal(models[0]?.id, 'default');
  assert.equal(models[0]?.isDefault, true);
  assert.deepEqual(models[0]?.reasoningEfforts, ['low', 'medium', 'high', 'max']);
  assert.equal(models[2]?.id, 'haiku');
  assert.equal(models[2]?.reasoningEfforts, undefined);
});

test('Claude Code driver allows custom proxy setups with tokenSource=none and reports missing binary honestly', async (t) => {
  const cwd = await makeWorkspace();

  // Custom proxy / gateway setups report tokenSource: "none" on initialize while still supplying models.
  const proxySetup = makeHarness(cwd, { env: { MOCK_CLAUDE_UNAUTH: '1' } });
  t.after(() => proxySetup.dispose());
  const proxyInfo = await proxySetup.describe();
  assert.equal(proxyInfo.availability, 'ready');
  assert.equal(proxyInfo.version, '2.1.337');

  const missing = createHarness('claude-code', {
    cwd,
    command: join(cwd, 'does-not-exist-claude'),
  });
  t.after(() => missing.dispose());
  const missingInfo = await missing.describe();
  assert.equal(missingInfo.availability, 'unavailable');
  assert.equal(missingInfo.version, null);
});

test('Claude Code driver bridges SDK MCP tools without duplicating native tool events', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const calls = [];
  sdk.mount({
    id: 'hh-test',
    version: '1',
    tools: [
      {
        name: 'goals_edit',
        description: 'Edit goal',
        inputSchema: {
          type: 'object',
          properties: { value: { type: 'string' } },
          required: ['value'],
        },
        async execute(input, ctx) {
          calls.push({ input, callId: ctx.callId });
          return { saved: input.value };
        },
      },
    ],
  });

  const session = await sdk.createConversation({ systemPrompt: 'Goal workspace rules.' });
  const run = sdk.startRun(session.id, 'CALL_MCP_TOOL TRIGGER_COMPACT');
  const events = [];
  for await (const event of run.events()) events.push(event);
  const result = await run.result;

  assert.equal(result.status, 'completed', result.failureDetails);
  assert.match(result.text, /mcp=\{"saved":"hello-mcp"\}/);
  assert.match(result.text, /sys=Goal workspace rules\./);
  assert.deepEqual(calls, [{ input: { value: 'hello-mcp' }, callId: 'toolu_mcp_1' }]);
  assert.ok(events.some((e) => e.type === 'context.compacted'));
  assert.ok(events.some((e) => e.type === 'usage.updated' && e.usage.cachedInputTokens === 3));
  assert.equal(events.filter((e) => e.type === 'tool.started' && e.source === 'native').length, 0);
  assert.equal(events.filter((e) => e.type === 'tool.started' && e.source === 'sdk').length, 1);
  await sdk.closeSession(session.id);
});

test('Claude Code driver handles native approvals, allow-session, full mode, and auto fallback', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd, { env: { MOCK_CLAUDE_NO_AUTO: '1' } });
  t.after(() => sdk.dispose());

  const session = await sdk.createConversation({ permission: 'ask' });

  // Deny once
  const denyRun = sdk.startRun(session.id, 'CALL_NATIVE_BASH');
  const seenKinds = [];
  for await (const event of denyRun.events()) {
    if (event.type === 'approval.requested') {
      seenKinds.push(event.request.kind);
      await sdk.respondApproval(denyRun.id, event.request.id, 'deny');
    }
  }
  const denied = await denyRun.result;
  assert.equal(denied.status, 'completed');
  assert.deepEqual(seenKinds, ['command']);
  assert.match(denied.text, /bash=denied/);

  // Allow for session -> second Bash call should not prompt again
  let prompts = 0;
  const allowSessionRun = sdk.startRun(session.id, 'CALL_NATIVE_BASH');
  for await (const event of allowSessionRun.events()) {
    if (event.type === 'approval.requested') {
      prompts++;
      await sdk.respondApproval(allowSessionRun.id, event.request.id, 'allow-session');
    }
  }
  assert.match((await allowSessionRun.result).text, /bash=allowed/);
  assert.equal(prompts, 1);

  const secondBash = sdk.startRun(session.id, 'CALL_NATIVE_BASH');
  for await (const event of secondBash.events()) {
    if (event.type === 'approval.requested') prompts++;
  }
  assert.match((await secondBash.result).text, /bash=allowed/);
  assert.equal(prompts, 1);

  // Write is a different approval kind (file-change) so it still prompts
  const writeKinds = [];
  const writeRun = sdk.startRun(session.id, 'CALL_NATIVE_WRITE');
  for await (const event of writeRun.events()) {
    if (event.type === 'approval.requested') {
      writeKinds.push(event.request.kind);
      await sdk.respondApproval(writeRun.id, event.request.id, 'allow');
    }
  }
  assert.deepEqual(writeKinds, ['file-change']);
  assert.match((await writeRun.result).text, /write=allowed/);
  await sdk.closeSession(session.id);

  // auto mode falls back cleanly to acceptEdits when CLI rejects auto
  const autoSession = await sdk.createConversation({ permission: 'auto' });
  const autoResult = await sdk.run(autoSession.id, 'hello');
  assert.equal(autoResult.status, 'completed');
  assert.match(autoResult.text, /perm=acceptEdits/);
  await sdk.closeSession(autoSession.id);

  // full mode skips approval prompts and applies bypassPermissions
  const fullSession = await sdk.createConversation({ permission: 'full' });
  const fullRun = sdk.startRun(fullSession.id, 'CALL_NATIVE_BASH');
  let fullPrompts = 0;
  for await (const event of fullRun.events()) {
    if (event.type === 'approval.requested') fullPrompts++;
  }
  const fullResult = await fullRun.result;
  assert.equal(fullPrompts, 0);
  assert.match(fullResult.text, /perm=bypassPermissions/);
  assert.match(fullResult.text, /bash=allowed/);
  await sdk.closeSession(fullSession.id);
});

test('Claude Code driver maps AskUserQuestion and denies cleanly when user input is disabled', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const session = await sdk.createConversation();
  const run = sdk.startRun(session.id, 'ASK_USER');
  for await (const event of run.events()) {
    if (event.type === 'user-input.requested') {
      assert.equal(event.request.questions.length, 1);
      assert.equal(event.request.questions[0]?.question, 'Pick color?');
      await sdk.respondUserInput(run.id, event.request.id, {
        [event.request.questions[0].id]: { answers: ['Blue'] },
      });
    }
  }
  const answered = await run.result;
  assert.equal(answered.status, 'completed');
  assert.match(answered.text, /answer=Blue/);

  // Background Goal run with userInputDeniedReason denies without hanging
  const bgRun = sdk.startRun(session.id, 'ASK_USER', {
    userInputDeniedReason: 'Background runs cannot ask interactive questions',
  });
  const bgResult = await bgRun.result;
  assert.equal(bgResult.status, 'completed');
  assert.match(bgResult.text, /answer=denied:Background runs cannot ask interactive questions/);
  await sdk.closeSession(session.id);
});

test('Claude Code driver supports model switching, effort updates, system prompt updates, images, resume, and fork', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const session = await sdk.createConversation({
    model: { id: 'default' },
    systemPrompt: 'v1-prompt',
  });
  const r1 = await sdk.run(session.id, 'turn 1', {
    inputBlocks: [
      { type: 'text', text: 'Inspect this image' },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
    ],
  });
  assert.equal(r1.status, 'completed');
  assert.match(r1.text, /model=default/);
  assert.match(r1.text, /sys=v1-prompt/);
  assert.match(r1.text, /images=1/);

  await sdk.setSessionModel(session.id, { id: 'opus', reasoningEffort: 'high' });
  await sdk.setSessionSystemPrompt(session.id, 'v2-prompt');
  const r2 = await sdk.run(session.id, 'turn 2');
  assert.equal(r2.status, 'completed');
  assert.match(r2.text, /model=opus/);
  assert.match(r2.text, /effort=high/);
  assert.match(r2.text, /sys=v2-prompt/);

  const forked = await sdk.forkConversation(session.nativeId, { systemPrompt: 'fork-prompt' });
  assert.notEqual(forked.nativeId, session.nativeId);
  const rFork = await sdk.run(forked.id, 'fork turn');
  assert.equal(rFork.status, 'completed');
  assert.match(rFork.text, new RegExp(`resumed=${session.nativeId}`));
  assert.match(rFork.text, new RegExp(`forked=${forked.nativeId}`));

  await sdk.closeSession(session.id);
  await sdk.closeSession(forked.id);
  await sdk.dispose();

  // Cross-instance resume
  const sdk2 = makeHarness(cwd);
  t.after(() => sdk2.dispose());
  const resumed = await sdk2.continueConversation(session.nativeId, {
    systemPrompt: 'resumed-prompt',
  });
  const rResumed = await sdk2.run(resumed.id, 'after restart');
  assert.equal(rResumed.status, 'completed');
  assert.match(rResumed.text, new RegExp(`resumed=${session.nativeId}`));
  await sdk2.closeSession(resumed.id);

  // Bad resume fails immediately
  const badResumeSdk = makeHarness(cwd, { env: { MOCK_CLAUDE_BAD_RESUME: '1' } });
  t.after(() => badResumeSdk.dispose());
  await assert.rejects(
    badResumeSdk.continueConversation('00000000-0000-0000-0000-000000000000'),
    /No conversation found with session ID/,
  );
});

test('Claude Code rejects a failed effort restart before dispatch and keeps the session resumable', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd, { env: { MOCK_CLAUDE_BAD_RESUME: '1' } });
  t.after(() => sdk.dispose());
  const session = await sdk.createConversation();
  const sibling = await sdk.createConversation();
  assert.equal((await sdk.run(session.id, 'first turn')).status, 'completed');

  const model = { id: 'opus', reasoningEffort: 'high' };
  await sdk.setSessionModel(session.id, model);
  const run = sdk.startRun(session.id, 'unsent turn');
  await assert.rejects(run.accepted, /No conversation found with session ID/);
  await assert.rejects(run.result, /No conversation found with session ID/);
  const events = await Array.fromAsync(run.events());
  assert.deepEqual(
    events.map((event) => event.type),
    ['run.rejected'],
  );
  assert.equal(events[0].outcomeUnknown, false);
  assert.equal(sdk.getSession(session.id).outcomeUnknown, false);
  await assert.rejects(sdk.run(session.id, 'before resume'), /Native session not bound/);

  // An effort change before the first turn still needs --session-id.
  await sdk.setSessionModel(sibling.id, model);
  const first = await sdk.run(sibling.id, 'still live');
  assert.equal(first.status, 'completed');
  assert.match(first.text, /effort=high/);

  await sdk.closeSession(session.id);
  const restarted = makeHarness(cwd);
  t.after(() => restarted.dispose());
  const resumed = await restarted.resumeSession(sdk.getSession(session.id), { model });
  const result = await restarted.run(resumed.id, 'new turn');
  assert.equal(result.status, 'completed');
  assert.match(result.text, new RegExp(`resumed=${session.nativeId}`));
  assert.match(result.text, /effort=high/);
});

test('Claude Code driver handles cancellation, quarantine on unresponsive cancel, and error classification', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const session = await sdk.createConversation();
  const slow = sdk.startRun(session.id, 'TRIGGER_SLOW');
  for await (const event of slow.events()) {
    if (event.type === 'text.delta') {
      await sdk.interrupt(slow.id);
      break;
    }
  }
  assert.equal((await slow.result).status, 'cancelled');

  // Error classification
  const err401 = await sdk.run(session.id, 'TRIGGER_401');
  assert.equal(err401.status, 'failed');
  assert.equal(err401.failureReason, 'model_authorization_failed');

  const err429 = await sdk.run(session.id, 'TRIGGER_429');
  assert.equal(err429.status, 'failed');
  assert.equal(err429.failureReason, 'model_rate_limited');

  const errBudget = await sdk.run(session.id, 'TRIGGER_BUDGET');
  assert.equal(errBudget.status, 'failed');
  assert.equal(errBudget.failureReason, 'model_quota_exhausted');

  // Transport crash during active turn returns unknown
  const crashed = await sdk.run(session.id, 'TRIGGER_CRASH');
  assert.equal(crashed.status, 'unknown');
  assert.equal(crashed.failureReason, 'runtime_connection_lost');
  assert.equal(sdk.getSession(session.id).pendingRunId, crashed.nativeId);
  await assert.rejects(sdk.closeSession(session.id), /reconciliation required/);

  // Quarantine when interrupt hangs
  const hangSdk = makeHarness(cwd, {
    timeoutMs: 300,
    env: { MOCK_CLAUDE_HANG_CANCEL: '1' },
  });
  t.after(() => hangSdk.dispose());
  const hangSession = await hangSdk.createConversation();
  const hangRun = hangSdk.startRun(hangSession.id, 'TRIGGER_SLOW');
  for await (const event of hangRun.events()) {
    if (event.type === 'text.delta') {
      await hangSdk.interrupt(hangRun.id);
      break;
    }
  }
  assert.equal((await hangRun.result).status, 'cancelled');
});

test('Claude Code driver does not emit unhandledRejection when CLI exits during pre-turn setup', async (t) => {
  const cwd = await makeWorkspace();
  const unhandled = [];
  const onUnhandledRejection = (reason) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandledRejection);
  t.after(() => {
    process.off('unhandledRejection', onUnhandledRejection);
  });

  // Exit while applying a pending model switch before the turn starts.
  const modelSdk = makeHarness(cwd, { env: { MOCK_CLAUDE_EXIT_ON_SET_MODEL: '1' } });
  t.after(() => modelSdk.dispose());
  const modelSession = await modelSdk.createConversation({ model: { id: 'default' } });
  await modelSdk.setSessionModel(modelSession.id, { id: 'opus' });
  const modelResult = await modelSdk.run(modelSession.id, 'after model switch');
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(modelResult.status, 'failed');
  assert.equal(modelResult.failureReason, 'runtime_connection_lost');
  assert.match(modelResult.failureDetails ?? '', /exited during set_model/);
  assert.equal(unhandled.length, 0);

  // Exit while applying a pending permission change on a live resumed session.
  const permDriver = new ClaudeCodeDriver({
    cwd,
    command: process.execPath,
    commandArgs: [fixture],
    env: { MOCK_CLAUDE_EXIT_ON_SET_PERMISSION: '1' },
  });
  t.after(() => permDriver.dispose());
  const baseSnapshot = {
    fingerprint: 'setup-exit-base',
    systemPrompt: '',
    tools: [],
  };
  const nativeId = await permDriver.create(baseSnapshot);
  await permDriver.resume(nativeId, {
    ...baseSnapshot,
    fingerprint: 'setup-exit-full',
    permission: 'full',
  });
  const permResult = await permDriver.run(nativeId, 'after permission switch', async () => null);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(permResult.status, 'failed');
  assert.equal(permResult.failureReason, 'runtime_connection_lost');
  assert.match(permResult.failureDetails ?? '', /exited during set_permission_mode/);
  assert.equal(unhandled.length, 0);
});

test('Claude Code driver isolates options.env from host process.env when provided', async (t) => {
  const cwd = await makeWorkspace();
  const previousSecret = process.env.HH_TEST_HOST_SECRET;
  process.env.HH_TEST_HOST_SECRET = 'host-secret-value';
  t.after(() => {
    if (previousSecret === undefined) delete process.env.HH_TEST_HOST_SECRET;
    else process.env.HH_TEST_HOST_SECRET = previousSecret;
  });

  const isolatedSdk = makeHarness(cwd, {
    env: { MOCK_CLAUDE_ISOLATED: '1' },
  });
  t.after(() => isolatedSdk.dispose());
  const isolatedSession = await isolatedSdk.createConversation();
  const isolatedRes = await isolatedSdk.run(isolatedSession.id, 'TRIGGER_ENV:HH_TEST_HOST_SECRET');
  assert.equal(isolatedRes.status, 'completed', isolatedRes.failureDetails);
  assert.match(isolatedRes.text, /env:HH_TEST_HOST_SECRET=missing/);

  const inheritedSdk = makeHarness(cwd);
  t.after(() => inheritedSdk.dispose());
  const inheritedSession = await inheritedSdk.createConversation();
  const inheritedRes = await inheritedSdk.run(
    inheritedSession.id,
    'TRIGGER_ENV:HH_TEST_HOST_SECRET',
  );
  assert.equal(inheritedRes.status, 'completed', inheritedRes.failureDetails);
  assert.match(inheritedRes.text, /env:HH_TEST_HOST_SECRET=host-secret-value/);
});

test('Claude Code driver cancels pre-turn setup abort without admitting or starting the run', async (t) => {
  const cwd = await makeWorkspace();
  const driver = new ClaudeCodeDriver({
    cwd,
    command: process.execPath,
    commandArgs: [fixture],
    env: { MOCK_CLAUDE_HANG_SET_MODEL: '1' },
  });
  t.after(() => driver.dispose());

  const nativeId = await driver.create({
    fingerprint: 'abort-setup',
    systemPrompt: '',
    tools: [],
    model: { id: 'default' },
  });
  await driver.setModel(nativeId, { id: 'opus' });

  const controller = new AbortController();
  let admittedCount = 0;
  let startedCount = 0;
  const execution = {
    admitted() {
      admittedCount += 1;
    },
    started() {
      startedCount += 1;
    },
    emit() {},
    async approve() {
      return 'deny';
    },
    expireApproval() {},
    async requestUserInput() {
      return { action: 'cancel' };
    },
    expireUserInput() {},
  };

  setTimeout(() => controller.abort(), 50);
  const result = await driver.run(
    nativeId,
    'aborted during setup',
    async () => null,
    controller.signal,
    execution,
  );

  assert.equal(result.status, 'cancelled');
  assert.equal(admittedCount, 0);
  assert.equal(startedCount, 0);
});

test('Claude Code driver resets model and permission overrides when cleared to undefined', async (t) => {
  const cwd = await makeWorkspace();
  const driver = new ClaudeCodeDriver({
    cwd,
    command: process.execPath,
    commandArgs: [fixture],
  });
  t.after(() => driver.dispose());

  const baseSnapshot = {
    fingerprint: 'reset-base',
    systemPrompt: '',
    tools: [],
    model: { id: 'opus' },
    permission: 'full',
  };
  const nativeId = await driver.create(baseSnapshot);
  const first = await driver.run(nativeId, 'turn 1', async () => null);
  assert.equal(first.status, 'completed');
  assert.match(first.text, /model=opus/);
  assert.match(first.text, /perm=bypassPermissions/);

  await driver.setModel(nativeId, undefined);
  await driver.resume(nativeId, {
    fingerprint: 'reset-cleared',
    systemPrompt: '',
    tools: [],
  });
  const second = await driver.run(nativeId, 'turn 2', async () => null);
  assert.equal(second.status, 'completed');
  assert.match(second.text, /model=default/);
  assert.match(second.text, /perm=default/);
});

test('Claude Code driver preserves all text segments in RunResult.text across tool calls', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd);
  t.after(() => sdk.dispose());

  const session = await sdk.createConversation();
  const handle = sdk.startRun(session.id, 'TRIGGER_MULTI_SEGMENT');
  let streamed = '';
  for await (const event of handle.events()) {
    if (event.type === 'text.delta') {
      streamed += event.text;
    }
  }
  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.match(result.text, /^Checking files\.\.\. /);
  assert.match(result.text, /model=default/);
  assert.equal(result.text, streamed);
});

test('Claude Code driver pauses idleTimer while SDK MCP tool execution is pending', async (t) => {
  const cwd = await makeWorkspace();
  const sdk = makeHarness(cwd, { timeoutMs: 250 });
  t.after(() => sdk.dispose());

  sdk.mount({
    id: 'hh-slow-test',
    version: '1',
    tools: [
      {
        name: 'slow_host_tool',
        description: 'Slow host tool',
        inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
        async execute() {
          await new Promise((resolve) => setTimeout(resolve, 450));
          return { ok: true, waited: true };
        },
      },
    ],
  });

  const session = await sdk.createConversation();
  const result = await sdk.run(session.id, 'CALL_MCP_TOOL');
  assert.equal(result.status, 'completed', result.failureDetails);
  assert.match(result.text, /waited/);

  const followUp = await sdk.run(session.id, 'after slow sdk tool');
  assert.equal(followUp.status, 'completed', followUp.failureDetails);
});
