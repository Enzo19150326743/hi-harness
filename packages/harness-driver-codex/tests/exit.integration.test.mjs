import assert from 'node:assert/strict';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Harness } from '@hi-harness/harness-adapter';
import { CodexDriver } from '@hi-harness/harness-driver-codex';

const frame = (message) => JSON.stringify(message) + '\n';
const reply =
  frame({
    method: 'item/completed',
    params: {
      threadId: 'thread',
      turnId: 'turn',
      item: { id: 'answer', type: 'agentMessage', text: '中文答复' },
    },
  }) +
  frame({
    method: 'turn/completed',
    params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
  });

const snapshot = { tools: [], systemPrompt: '', fingerprint: 'test' };

function startDriver(t, { acknowledge = true, onConnectionLost } = {}) {
  // Deliver process exit and pipe events independently of OS scheduling.
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const processes = [];
  const requests = [];
  t.mock.method(ChildProcess.prototype, 'spawn', function () {
    processes.push(this);
    this.pid = processes.length;
    const threadId = processes.length === 1 ? 'thread' : 'other';
    this.stdin = new PassThrough();
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.stdin.on('data', (data) => {
      const { id, method } = JSON.parse(data);
      requests.push({ id, method });
      const respond = (result) => this.stdout.write(frame({ id, result }));
      if (method === 'initialize') respond({ userAgent: 'codex/0.166.0' });
      if (method === 'thread/start') respond({ thread: { id: threadId } });
      if (method === 'thread/resume') respond({ thread: { id: 'thread' } });
      if (method === 'turn/start' && acknowledge) respond({ turn: { id: 'turn' } });
      if (method === 'thread/read')
        respond({ thread: { id: 'thread', turns: [{ id: 'turn', status: 'inProgress' }] } });
    });
  });
  const driver = new CodexDriver({
    cwd: process.cwd(),
    command: process.execPath,
    reconnectOnDisconnect: true,
    onConnectionLost,
    timeoutMs: 1000,
  });
  t.after(async () => {
    for (const child of processes) {
      if (child.exitCode === null) exit(child);
      child.stdout.end();
    }
    await driver.dispose();
    // Let stream close callbacks run before the next test installs its clock.
    await setImmediate();
  });
  return { child: processes[0], driver, requests, processes };
}

async function startTurn(t, options) {
  const fixture = startDriver(t, options);
  const { driver } = fixture;
  const id = await driver.create(snapshot);
  const callTool = t.mock.fn(async () => null);
  const controller = new AbortController();
  const result = driver.run(id, 'hello', callTool, controller.signal);
  await setImmediate();
  return { ...fixture, result, callTool, controller };
}

function exit(child) {
  child.exitCode = 0;
  child.emit('exit', 0, null);
}

test('Codex reports idle disconnect and reconnects before stdout closes', async (t) => {
  const onConnectionLost = t.mock.fn();
  const { child, driver } = startDriver(t, { onConnectionLost });
  await driver.create(snapshot);
  exit(child);
  assert.equal(onConnectionLost.mock.callCount(), 1);
  assert.equal(await driver.create(snapshot), 'other');
  child.stdout.end();
  await setImmediate();
  assert.equal(onConnectionLost.mock.callCount(), 1);
});

test('Codex resumes a bound thread for a new turn before the old pipe closes', async (t) => {
  const { child, driver, processes, requests } = startDriver(t);
  const id = await driver.create(snapshot);
  exit(child);
  await driver.prepareRun(id);
  const result = driver.run(id, 'hello', async () => null);
  await setImmediate();
  assert.deepEqual(
    requests.slice(-2).map(({ method }) => method),
    ['thread/resume', 'turn/start'],
  );
  processes[1].stdout.write(reply);
  assert.equal((await result).status, 'completed');
});

test('Codex reconnects another session without racing wake recovery against old output', async (t) => {
  const { child, driver, result, requests } = await startTurn(t);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 60_000);
  exit(child);
  assert.equal(await driver.create(snapshot), 'other');
  t.mock.timers.tick(5000);
  await setImmediate();
  assert.ok(!requests.some(({ method }) => method === 'thread/read'));
  child.stdout.write(reply);
  const outcome = await result;
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.text, '中文答复');
});

for (const order of ['before', 'after']) {
  test(`Codex cancels ${order} process exit without waiting for stdout`, async (t) => {
    const { child, result, controller, requests } = await startTurn(t);
    if (order === 'after') exit(child);
    controller.abort();
    if (order === 'before') {
      assert.equal(requests.at(-1).method, 'turn/interrupt');
      exit(child);
    }
    const outcome = await Promise.race([result, setImmediate()]);
    assert.equal(outcome?.status, 'unknown');
    assert.equal(outcome.failureReason, 'runtime_connection_lost');
  });
}

test('Codex expires prompts and stops pending tools on exit while keeping the reply', async (t) => {
  const { child, driver } = startDriver(t);
  const harness = new Harness(driver);
  const execute = t.mock.fn(async () => 1);
  harness.mount({
    id: 'test',
    version: '1.0.0',
    tools: [{ name: 'probe', description: 'probe', inputSchema: { type: 'object' }, execute }],
  });
  const session = await harness.createConversation();
  let allow;
  const policy = new Promise((resolve) => {
    allow = resolve;
  });
  const run = harness.startRun(session.id, 'hello', {
    authorizeTool: ({ callId }) => (callId === 'pending' ? policy : 'ask'),
  });
  await run.accepted;
  const send = (id, method, params) =>
    child.stdout.write(
      frame({ id, method, params: { threadId: 'thread', turnId: 'turn', ...params } }),
    );
  send(1, 'item/commandExecution/requestApproval', { itemId: 'command' });
  send(2, 'item/tool/requestUserInput', {
    itemId: 'input',
    questions: [{ id: 'q', header: 'Q', question: 'Proceed?' }],
  });
  for (const callId of ['approval', 'pending'])
    send(callId, 'item/tool/call', { callId, tool: 'probe', arguments: {} });
  const prompts = [];
  for await (const event of run.events()) {
    if (event.type === 'approval.requested' || event.type === 'user-input.requested')
      prompts.push(event.request.id);
    if (prompts.length === 3) break;
  }
  exit(child);
  allow('allow');
  await setImmediate();
  assert.equal(execute.mock.callCount(), 0);
  assert.throws(
    () => harness.respondUserInput(run.id, 'codex:2', { q: { answers: ['yes'] } }),
    /expired/,
  );
  for (const id of prompts.filter((id) => id !== 'codex:2'))
    assert.throws(() => harness.respondApproval(run.id, id, 'allow'), /expired/);
  child.stdout.write(reply);
  const outcome = await run.result;
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.text, '中文答复');
  await harness.dispose();
});

test('Codex stops writing on exit but accepts the outstanding steer receipt', async (t) => {
  const { child, driver, result, requests, callTool } = await startTurn(t);
  const receipt = driver.steer('thread', 'turn', 'more');
  const { id } = requests.at(-1);
  exit(child);
  await assert.rejects(driver.steer('thread', 'turn', 'late'), /disconnected/);
  child.stdin.emit('error', new Error('late pipe error'));
  child.stdout.write(frame({ id, result: { turnId: 'turn' } }));
  assert.equal((await receipt).status, 'accepted');
  child.stdout.write(
    frame({
      id: 'late',
      method: 'item/tool/call',
      params: { threadId: 'thread', turnId: 'turn', tool: 'edit' },
    }),
  );
  child.stdout.write(reply);
  assert.equal((await result).status, 'completed');
  assert.equal(callTool.mock.callCount(), 0);
});

test('Codex bounds a stalled pipe after exit even for an accepted turn', async (t) => {
  const { child, result } = await startTurn(t);
  exit(child);
  t.mock.timers.tick(30_000);
  assert.equal((await result).failureReason, 'runtime_connection_lost');
});

test('Codex disposal ends an incomplete turn without waiting for stdout', async (t) => {
  const { child, driver, result } = await startTurn(t);
  exit(child);
  await driver.dispose();
  assert.equal((await result).failureReason, 'runtime_connection_lost');
});

test('Codex keeps the acceptance timeout without a turn receipt', async (t) => {
  const { child, result } = await startTurn(t, { acknowledge: false });
  t.mock.timers.tick(1000);
  assert.equal((await result).failureReason, 'runtime_timeout');
  exit(child);
});

for (const wake of [false, true]) {
  for (const timing of ['before exit', 40, 1800, 'missing']) {
    const order = typeof timing === 'number' ? timing + ' ms after exit' : timing;
    test(
      `Codex ${wake ? 'on wake' : 'while awake'}: reply ${order}`,
      { timeout: 2000 },
      async (t) => {
        const { child, result } = await startTurn(t);
        if (wake) {
          const now = Date.now();
          t.mock.method(Date, 'now', () => now + 60_000);
        }
        if (timing === 'before exit') child.stdout.write(reply);
        exit(child);
        if (typeof timing === 'number') {
          t.mock.timers.tick(timing);
          child.stdout.write(reply);
        }
        child.stdout.end();
        await setImmediate();
        if (wake) t.mock.timers.tick(5000);
        const { status, text, failureReason } = await result;
        if (timing === 'missing') {
          assert.equal(status, wake ? 'failed' : 'unknown');
          assert.equal(
            failureReason,
            wake ? 'runtime_wake_interrupted' : 'runtime_connection_lost',
          );
          assert.equal(text, '');
        } else {
          assert.equal(status, 'completed');
          assert.equal(text, '中文答复');
        }
      },
    );
  }
}
