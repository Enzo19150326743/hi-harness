import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Harness } from '../dist/index.js';
import { AcpDriver, AcpSessionDriver, AcpTransportError } from '../dist/driver-acp.js';

const options = {
  cwd: process.cwd(),
  command: process.execPath,
  commandArgs: [fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url))],
  timeoutMs: 2000,
};
function fixture(t, name = 'test-acp', overrides = {}) {
  const harness = new Harness(new AcpDriver('fixture', { ...options, ...overrides }, name));
  t.after(() => harness.dispose());
  return harness;
}

function sessionFixture(t) {
  const clients = [];
  const prompts = [];
  class SessionDriver extends AcpSessionDriver {
    mapPermissionMode() {
      return 'default';
    }
    async startClient() {
      const client = {
        alive: true,
        async stop() {
          this.alive = false;
        },
        async request(method, params) {
          if (method === 'session/new') {
            return { sessionId: String(clients.length), modes: { currentModeId: 'default' } };
          }
          if (method === 'session/close') return {};
          assert.equal(method, 'session/prompt');
          prompts.push(params.sessionId);
          if (this.dropReply) {
            this.alive = false;
            throw new AcpTransportError('runtime_connection_lost');
          }
          return { stopReason: 'end_turn' };
        },
      };
      clients.push(client);
      return { client, info: { protocolVersion: 1 }, env: {} };
    }
  }
  const harness = new Harness(new SessionDriver('fixture', options, 'unused', 'Fixture'));
  t.after(() => harness.dispose());
  return { harness, clients, prompts };
}

test('a live ACP peer cannot accept turns for a disconnected session', async (t) => {
  const { harness, clients, prompts } = sessionFixture(t);
  const idle = await harness.createConversation();
  assert.equal((await harness.run(idle.id, 'first')).status, 'completed');
  const owner = clients.at(-1);
  const other = await harness.createConversation();
  owner.alive = false;
  const caps = await harness.describeCapabilities({ nativeSessionId: idle.nativeId });
  assert.equal(caps.capabilities['turn.start'].status, 'unavailable');
  await assert.rejects(harness.run(idle.id, 'second'), /runtime_connection_lost/);
  assert.equal(harness.getSession(idle.id).outcomeUnknown, false);
  await harness.closeSession(idle.id);
  assert.equal((await harness.run(other.id, 'fresh')).status, 'completed');
  assert.deepEqual(prompts, [idle.nativeId, other.nativeId]);
});

test('a shared ACP session can disconnect during the before hook without dispatch', async (t) => {
  const { harness, clients, prompts } = sessionFixture(t);
  harness.mount({
    id: 'disconnect',
    version: '1',
    hooks: {
      'run.before': async () => {
        clients.at(-1).alive = false;
      },
    },
  });
  const session = await harness.createConversation();
  await assert.rejects(harness.run(session.id, 'unsent'), /runtime_connection_lost/);
  await harness.closeSession(session.id);
  assert.deepEqual(prompts, []);
});

test('a lost ACP prompt reply keeps the pending run and blocks replay', async (t) => {
  const { harness, clients, prompts } = sessionFixture(t);
  const session = await harness.createConversation();
  clients.at(-1).dropReply = true;
  const result = await harness.run(session.id, 'sent');
  assert.equal(result.status, 'unknown');
  assert.ok(result.nativeId);
  assert.equal(harness.getSession(session.id).pendingRunId, result.nativeId);
  await assert.rejects(harness.run(session.id, 'retry'), /reconciliation required/);
  assert.deepEqual(prompts, [session.nativeId]);
});

test('ACP validates peer identity before starting conversations', async (t) => {
  const harness = fixture(t, 'wrong executable');
  assert.equal((await harness.describe()).availability, 'unavailable');
  await assert.rejects(harness.createConversation(), /unavailable/i);
});

test('ACP routes ordered text, tool updates and native approval to the pending turn', async (t) => {
  const harness = fixture(t);
  const session = await harness.createConversation({ systemPrompt: 'Initial guidance' });
  await harness.setSessionSystemPrompt(session.id, 'Use these revisions');
  const run = harness.startRun(session.id, 'read');
  const events = [];
  for await (const event of run.events()) {
    events.push(event);
    if (event.type === 'approval.requested')
      await harness.respondApproval(run.id, event.request.id, 'allow-session');
  }
  const { status, text } = await run.result;
  assert.equal(status, 'completed');
  assert.equal(
    text,
    'Runtime instructions:\n[hi-harness instructions chars 19]\nUse these revisions\n\n one',
  );
  assert.equal(
    text,
    events
      .filter((e) => e.type === 'text.delta')
      .map((e) => e.text)
      .join(''),
  );
  assert.deepEqual(
    events.filter((e) => e.type.startsWith('tool.')).map((e) => e.type),
    ['tool.started', 'tool.completed'],
  );
  assert.equal(events.filter((e) => e.type === 'approval.requested').length, 1);
  assert.equal(events.at(-1).type, 'run.finished');
  await harness.closeSession(session.id);
  const resumed = await harness.continueConversation(session.nativeId);
  assert.equal(resumed.nativeId, session.nativeId);
});

async function recordedPrompts(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-acp-instructions-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const wire = join(cwd, 'prompts.jsonl');
  const driver = new AcpDriver(
    'fixture',
    { ...options, cwd, commandArgs: [options.commandArgs[0], 'test-acp', wire] },
    'test-acp',
  );
  const harness = new Harness(driver);
  t.after(() => harness.dispose());
  async function prompts() {
    return (await readFile(wire, 'utf8'))
      .trim()
      .split('\n')
      .map((line) =>
        JSON.parse(line)
          .slice(0, -1)
          .map((block) => block.text),
      );
  }
  return { driver, harness, prompts };
}

test('ACP retries an unconfirmed prompt and preserves the last delivery through unsent changes', async (t) => {
  const { harness, prompts } = await recordedPrompts(t);
  const session = await harness.createConversation({ systemPrompt: 'First' });
  const cancelled = harness.startRun(session.id, 'wait-before-update');
  await cancelled.accepted;
  await harness.interrupt(cancelled.id);
  assert.equal((await cancelled.result).status, 'cancelled');

  const send = async (id) => {
    assert.equal((await harness.run(id, 'inspect-selection')).status, 'completed');
  };
  await send(session.id);
  await harness.setSessionSystemPrompt(session.id, 'Unsent');
  await harness.setSessionSystemPrompt(session.id, 'First');
  await send(session.id);
  await harness.setSessionSystemPrompt(session.id, 'Revised');
  await harness.setSessionSystemPrompt(session.id, 'Revised');
  await send(session.id);
  await send(session.id);
  await harness.setSessionSystemPrompt(session.id, 'Unsent');
  await harness.closeSession(session.id);
  const unused = await harness.continueConversation(session.nativeId, { systemPrompt: 'Unsent' });
  await harness.closeSession(unused.id);

  const same = await harness.continueConversation(session.nativeId, { systemPrompt: 'Revised' });
  await send(same.id);
  await harness.closeSession(same.id);
  const changed = await harness.continueConversation(session.nativeId, { systemPrompt: 'New' });
  await send(changed.id);
  await send(changed.id);
  await harness.setSessionSystemPrompt(changed.id, '');
  await send(changed.id);
  await send(changed.id);
  const first = 'Runtime instructions:\n[hi-harness instructions chars 5]\nFirst\n\n';
  const replace =
    'Runtime instructions:\nReplace the previous runtime instructions with the following.\n';
  const revised = replace + '[hi-harness instructions chars 7]\nRevised\n\n';
  const next = replace + '[hi-harness instructions chars 3]\nNew\n\n';
  const clear = 'Runtime instructions:\nThe previous runtime instructions no longer apply.\n\n';
  assert.deepEqual(await prompts(), [
    [first],
    [first],
    [],
    [revised],
    [],
    [],
    [next],
    [],
    [clear],
    [],
  ]);
});

test('ACP resends reverted instructions after an unconfirmed change or withdrawal', async (t) => {
  const { driver, harness, prompts } = await recordedPrompts(t);
  const session = await harness.createConversation({ systemPrompt: 'First' });
  const send = async () => {
    assert.equal((await harness.run(session.id, 'inspect-selection')).status, 'completed');
  };
  const cancelBeforeUpdate = async () => {
    const run = harness.startRun(session.id, 'wait-before-update');
    await run.accepted;
    await harness.interrupt(run.id);
    assert.equal((await run.result).status, 'cancelled');
  };

  await send();

  // Revert after an unconfirmed revision while the session stays open.
  await harness.setSessionSystemPrompt(session.id, 'Revised');
  await cancelBeforeUpdate();
  await harness.setSessionSystemPrompt(session.id, 'First');
  await send();
  await send();

  // Revert back to empty after an unconfirmed non-empty revision.
  await harness.setSessionSystemPrompt(session.id, '');
  await send();
  await harness.setSessionSystemPrompt(session.id, 'Temporary');
  await cancelBeforeUpdate();
  await harness.setSessionSystemPrompt(session.id, '');
  await send();
  await send();

  // Revert after an unconfirmed withdrawal that ended with an unknown outcome while open.
  const open = await driver.create({ systemPrompt: 'First', tools: [] });
  assert.equal((await driver.run(open, 'inspect-selection', async () => '')).status, 'completed');
  await driver.setSystemPrompt(open, '');
  assert.equal((await driver.run(open, 'lost-response', async () => '')).status, 'unknown');
  await driver.setSystemPrompt(open, 'First');
  assert.equal((await driver.run(open, 'inspect-selection', async () => '')).status, 'completed');
  assert.equal((await driver.run(open, 'inspect-selection', async () => '')).status, 'completed');

  const first = 'Runtime instructions:\n[hi-harness instructions chars 5]\nFirst\n\n';
  const replace =
    'Runtime instructions:\nReplace the previous runtime instructions with the following.\n';
  const replaceFirst = replace + '[hi-harness instructions chars 5]\nFirst\n\n';
  const revised = replace + '[hi-harness instructions chars 7]\nRevised\n\n';
  const temporary = 'Runtime instructions:\n[hi-harness instructions chars 9]\nTemporary\n\n';
  const clear = 'Runtime instructions:\nThe previous runtime instructions no longer apply.\n\n';
  assert.deepEqual(await prompts(), [
    [first],
    [revised],
    [replaceFirst],
    [],
    [clear],
    [temporary],
    [clear],
    [],
    [first],
    [clear],
    [replaceFirst],
    [],
  ]);
});

test('ACP recognizes terminal stops, usage and partial output as delivery', async (t) => {
  const { harness, prompts } = await recordedPrompts(t);
  for (const reason of [
    'max_tokens',
    'refusal',
    'max_turn_requests',
    'cancel-after-usage',
    'wait-cancel-error',
  ]) {
    const session = await harness.createConversation({ systemPrompt: 'Guidance' });
    const run = harness.startRun(session.id, reason);
    if (reason === 'wait-cancel-error') {
      await run.accepted;
      await harness.interrupt(run.id);
    }
    const result = await run.result;
    assert.equal(result.status, reason.includes('cancel') ? 'cancelled' : 'failed');
    assert.equal((await harness.run(session.id, 'inspect-selection')).status, 'completed');
    const [initial, next] = (await prompts()).slice(-2);
    assert.equal(initial.length, 1);
    assert.deepEqual(next, [], reason);
    await harness.closeSession(session.id);
  }
});

test('ACP replays instructions once after completed compaction and keeps delivery across process loss', async (t) => {
  const { harness, prompts } = await recordedPrompts(t);
  const opts = { systemPrompt: 'Do not lose this' };
  const session = await harness.createConversation(opts);
  for (const input of ['compact', 'inspect-selection', 'compact-failed', 'inspect-selection']) {
    const run = harness.startRun(session.id, input);
    const events = await Array.fromAsync(run.events());
    assert.equal((await run.result).status, 'completed');
    assert.equal(
      events.filter((e) => e.type === 'context.compacted').length,
      input === 'compact' ? 1 : 0,
    );
  }
  const other = await harness.createConversation();
  assert.equal((await harness.run(other.id, 'disconnect')).status, 'unknown');
  await harness.closeSession(session.id);
  const resumed = await harness.continueConversation(session.nativeId, opts);
  assert.equal((await harness.run(resumed.id, 'inspect-selection')).status, 'completed');
  assert.deepEqual(
    (await prompts()).map((parts) => parts.length),
    [1, 1, 0, 0, 0, 0],
  );
});

test('ACP can interrupt before the first update, and transport loss leaves outcome unknown', async (t) => {
  const harness = fixture(t);
  const session = await harness.createConversation();
  const deadline = AbortSignal.timeout(3000);
  const run = harness.startRun(session.id, 'wait-before-update', { signal: deadline });
  assert.equal((await harness.interrupt(run.id)).status, 'accepted');
  assert.equal((await run.result).status, 'cancelled');
  assert.equal(deadline.aborted, false);
  const events = await Array.fromAsync(run.events());
  assert.ok(events.some((event) => event.type === 'run.accepted'));
  assert.ok(!events.some((event) => event.type === 'run.started'));
  const disconnected = harness.startRun(session.id, 'disconnect');
  assert.equal((await disconnected.result).status, 'unknown');
  assert.equal(harness.getSession(session.id).outcomeUnknown, true);
});

test('a failed handshake can be retried after the executable becomes available', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-acp-install-'));
  const script = join(cwd, 'acp-agent.mjs');
  const driver = new AcpDriver('fixture', { ...options, cwd, commandArgs: [script] }, 'test-acp');
  t.after(async () => {
    await driver.dispose();
    await rm(cwd, { recursive: true, force: true });
  });
  assert.equal((await driver.describe()).availability, 'unavailable');
  await copyFile(options.commandArgs[0], script);
  assert.equal((await driver.describe()).availability, 'ready');
});

test('concurrent ACP receipt resumes admit one caller and a failed resume can be retried', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'hh-acp-resume-'));
  const log = join(cwd, 'requests.log');
  const harness = fixture(t, 'test-acp', {
    cwd,
    env: { ...process.env, ACP_FIXTURE_REQUEST_LOG: log },
  });
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const receipt = await harness.createConversation();
  await harness.closeSession(receipt.id);
  const [resumed] = await Promise.all([
    harness.resumeSession(receipt),
    assert.rejects(harness.resumeSession(receipt), /already open/),
  ]);
  assert.equal(
    (await readFile(log, 'utf8')).split('\n').filter((m) => m === 'session/resume').length,
    1,
  );
  await harness.closeSession(resumed.id);

  await assert.rejects(
    harness.continueConversation(receipt.nativeId, { model: { id: 'missing-model' } }),
    /Invalid fixture model option/,
  );
  const recovered = await harness.resumeSession(receipt);
  await harness.closeSession(recovered.id);
});

test('an ACP request-cancelled response preserves partial text and permits the next turn', async (t) => {
  const harness = fixture(t);
  const session = await harness.createConversation();
  const run = harness.startRun(session.id, 'wait-cancel-error');
  await harness.interrupt(run.id);
  const result = await run.result;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.text, 'Fixture response');
  const next = harness.startRun(session.id, 'wait');
  await harness.interrupt(next.id);
  assert.equal((await next.result).status, 'cancelled');
});

test('new sessions can reconnect without sending older sessions to the replacement process', async (t) => {
  const harness = fixture(t);
  const idle = await harness.createConversation();
  const interrupted = await harness.createConversation();
  const model = { id: 'fixture-alternate' };
  assert.equal(harness.canSetSessionModel(idle.id, model), true);
  assert.equal((await harness.run(interrupted.id, 'disconnect')).status, 'unknown');
  assert.equal(harness.canSetSessionModel(idle.id, model), false);
  const next = await harness.createConversation({ model });
  assert.notEqual(next.nativeId, idle.nativeId);
  assert.equal(harness.canSetSessionModel(idle.id, model), false);
  const selected = JSON.parse((await harness.run(next.id, 'inspect-selection')).text);
  assert.equal(selected.sessionId, next.nativeId);
  assert.equal(selected.model, model.id);
  await assert.rejects(harness.run(idle.id, 'do not dispatch'), /ACP session disconnected/);
  const run = harness.startRun(next.id, 'wait');
  await run.accepted;
  await harness.interrupt(run.id);
  assert.equal((await run.result).status, 'cancelled');
  await harness.closeSession(idle.id);
});

test('a timed-out cancellation isolates its session until the peer settles the prompt', async (t) => {
  const driver = new AcpDriver('fixture', { ...options, timeoutMs: 1000 }, 'test-acp');
  const harness = new Harness(driver);
  t.after(() => harness.dispose());
  const stalled = await harness.createConversation();
  const other = await harness.createConversation();
  const pending = harness.startRun(stalled.id, 'ignore-cancel');
  await pending.accepted;
  const model = { id: 'fixture-alternate' };
  assert.throws(() => harness.canSetSessionModel(stalled.id, model), /Session busy/);
  assert.throws(() => driver.canSetModel(stalled.nativeId, model), {
    name: 'ModelSwitchBusyError',
  });
  await assert.rejects(harness.setSessionModel(stalled.id, model), /Session busy/);
  await assert.rejects(
    driver.setSystemPrompt(stalled.nativeId, 'busy'),
    /pending prompt|unavailable/,
  );
  await harness.interrupt(pending.id);
  const result = await pending.result;
  assert.equal(result.status, 'unknown');
  assert.equal(result.failureReason, 'runtime_timeout');
  assert.throws(() => driver.canSetModel(stalled.nativeId, model), {
    name: 'ModelSwitchBusyError',
  });
  await assert.rejects(driver.setSystemPrompt(stalled.nativeId, 'later'), /pending prompt/);
  await assert.rejects(driver.prepareRun(stalled.nativeId), /pending prompt/);
  await assert.rejects(driver.run(stalled.nativeId, 'do not dispatch'), /pending prompt/);
  await driver.close(stalled.nativeId);
  await assert.rejects(driver.resume(stalled.nativeId, {}), /pending prompt/);

  // The peer delivers late output and requests permission on the stalled session.
  const run = harness.startRun(other.id, 'settle-neighbor');
  const events = [];
  for await (const event of run.events()) {
    events.push(event);
    if (event.type === 'approval.requested')
      await harness.respondApproval(run.id, event.request.id, 'deny');
  }
  const neighbor = await run.result;
  assert.equal(neighbor.status, 'completed');
  assert.equal(neighbor.text, 'Fixture response');
  assert.ok(!events.some((event) => event.type === 'approval.requested'));

  assert.equal(harness.getSession(stalled.id).outcomeUnknown, true);
  await driver.resume(stalled.nativeId, { systemPrompt: '' });
  await driver.prepareRun(stalled.nativeId);
});

test('ACP MCP endpoints enforce the session catalog and active turn across close and resume', async (t) => {
  const harness = fixture(t);
  const calls = [];
  harness.mount({
    id: 'host',
    version: '1',
    tools: ['goals_get', 'goals_edit'].map((name) => ({
      name,
      description: name,
      inputSchema: { type: 'object' },
      async execute(value) {
        calls.push(name);
        return value;
      },
    })),
  });
  const owner = await harness.createConversation({ toolNames: ['goals_edit'] });
  const neighbor = await harness.createConversation({ toolNames: ['goals_get'] });
  async function endpoint(session) {
    return JSON.parse((await harness.run(session.id, 'mcp-endpoint')).text);
  }
  async function request(endpoint, method, params = {}, headers = endpoint.headers) {
    const response = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...Object.fromEntries(headers.map(({ name, value }) => [name, value])),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    if (!response.ok) return response.status;
    const body = await response.text();
    return JSON.parse(body.startsWith('{') ? body : body.match(/^data: (.+)$/m)[1]).result;
  }
  const first = await endpoint(owner);
  const other = await endpoint(neighbor);
  assert.equal(await request(first, 'tools/list', {}, other.headers), 401);
  assert.deepEqual(
    (await request(first, 'tools/list')).tools.map((t) => t.name),
    ['goals_edit'],
  );
  const call = (endpoint, name) =>
    request(endpoint, 'tools/call', { name, arguments: { title: 'local' } });
  assert.equal((await call(first, 'goals_edit')).isError, true);
  const active = harness.startRun(owner.id, 'wait');
  for await (const e of active.events()) if (e.type === 'text.delta') break;
  assert.equal((await call(other, 'goals_get')).isError, true);
  assert.equal((await call(first, 'goals_get')).isError, true);
  assert.deepEqual((await call(first, 'goals_edit')).content, [
    { type: 'text', text: '{"title":"local"}' },
  ]);
  await call(first, 'goals_edit');
  assert.deepEqual(calls, ['goals_edit']);
  await harness.interrupt(active.id);
  await active.result;
  assert.equal((await call(first, 'goals_edit')).isError, true);
  await harness.closeSession(owner.id);
  await assert.rejects(request(first, 'tools/list'));
  const resumed = await harness.continueConversation(owner.nativeId, { toolNames: ['goals_edit'] });
  const next = await endpoint(resumed);
  assert.equal(await request(next, 'tools/list', {}, first.headers), 401);
  assert.deepEqual(
    (await request(next, 'tools/list')).tools.map((t) => t.name),
    ['goals_edit'],
  );
});

test('ACP switches model and reasoning effort in-session and rolls back rejected changes', async (t) => {
  const harness = fixture(t);
  const models = await harness.listModels();
  assert.deepEqual(models[0].reasoningEfforts, ['off', 'low', 'high', 'max']);
  assert.equal(models[0].defaultReasoningEffort, 'high');

  const session = await harness.createConversation({
    model: { id: 'fixture-default', reasoningEffort: 'high' },
  });
  assert.equal(harness.canSetSessionModel(session.id, { id: 'fixture-alternate' }), true);
  assert.equal(harness.canSetSessionModel(session.id, { id: 'missing' }), false);
  assert.equal(
    harness.canSetSessionModel(session.id, { id: 'fixture-default', provider: 'other' }),
    false,
  );
  for (let turn = 0; turn < 10; turn++) {
    const first = JSON.parse((await harness.run(session.id, 'inspect-selection')).text);
    assert.deepEqual(first, {
      sessionId: session.nativeId,
      model: 'fixture-default',
      reasoningEffort: 'high',
    });
  }

  const switched = await harness.setSessionModel(session.id, {
    id: 'fixture-alternate',
    reasoningEffort: 'low',
  });
  assert.equal(switched.nativeId, session.nativeId);
  const second = JSON.parse((await harness.run(session.id, 'inspect-selection')).text);
  assert.deepEqual(second, {
    sessionId: session.nativeId,
    model: 'fixture-alternate',
    reasoningEffort: 'low',
  });

  await assert.rejects(
    harness.setSessionModel(session.id, {
      id: 'fixture-default',
      reasoningEffort: 'unsupported',
    }),
    /Invalid fixture model option/,
  );
  const afterRejected = JSON.parse((await harness.run(session.id, 'inspect-selection')).text);
  assert.deepEqual(afterRejected, {
    sessionId: session.nativeId,
    model: 'fixture-alternate',
    reasoningEffort: 'low',
  });
});

test('ACP holds prompts until a failed model switch rolls back both native settings', async (t) => {
  const harness = fixture(t, 'test-acp', {
    env: {
      ...process.env,
      ACP_FIXTURE_REJECT_ROLLBACKS: '2',
      ACP_FIXTURE_RESET_EFFORT_ON_MODEL: '1',
    },
  });
  const session = await harness.createConversation({
    model: { id: 'fixture-default', reasoningEffort: 'low' },
  });

  await assert.rejects(
    harness.setSessionModel(session.id, {
      id: 'fixture-alternate',
      reasoningEffort: 'unsupported',
    }),
    /ACP session configuration rollback failed/,
  );
  await assert.rejects(harness.run(session.id, 'inspect-selection'), /Fixture rollback rejected/);

  const recovered = await harness.run(session.id, 'inspect-selection');
  assert.equal(recovered.status, 'completed');
  assert.deepEqual(JSON.parse(recovered.text), {
    sessionId: session.nativeId,
    model: 'fixture-default',
    reasoningEffort: 'low',
  });
});

test('ACP restores native settings when a model override fails during resume', async (t) => {
  const harness = fixture(t, 'test-acp', {
    env: { ...process.env, ACP_FIXTURE_RESET_EFFORT_ON_MODEL: '1' },
  });
  const session = await harness.createConversation({
    model: { id: 'fixture-default', reasoningEffort: 'low' },
  });
  await harness.closeSession(session.id);

  await assert.rejects(
    harness.continueConversation(session.nativeId, {
      model: { id: 'fixture-alternate', reasoningEffort: 'unsupported' },
    }),
    /Invalid fixture model option/,
  );
  const resumed = await harness.continueConversation(session.nativeId);
  const inspected = await harness.run(resumed.id, 'inspect-selection');
  assert.deepEqual(JSON.parse(inspected.text), {
    sessionId: session.nativeId,
    model: 'fixture-default',
    reasoningEffort: 'low',
  });
});

test('ACP discovers paginated session summaries via session/list and resumes a page-2 session', async (t) => {
  const harness = fixture(t);
  const caps = await harness.describeCapabilities();
  assert.equal(caps.capabilities['history.search'].status, 'supported');
  assert.equal(caps.capabilities['history.read'].status, 'unsupported');

  const page1 = await harness.searchHistory();
  assert.equal(page1.items.length, 1);
  assert.equal(page1.items[0].nativeSessionId, 'history-page-1-session');
  assert.equal(page1.nextCursor, 'page-2');

  const page2 = await harness.searchHistory({ cursor: page1.nextCursor });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].nativeSessionId, 'history-page-2-session');
  assert.equal(page2.nextCursor, undefined);

  const resumed = await harness.continueConversation(page2.items[0].nativeSessionId);
  assert.equal(resumed.nativeId, 'history-page-2-session');
  const reply = JSON.parse((await harness.run(resumed.id, 'inspect-selection')).text);
  assert.equal(reply.sessionId, 'history-page-2-session');
});

test('ACP preserves resource links and gates image blocks on advertised promptCapabilities', async (t) => {
  const withoutImages = fixture(t);
  assert.equal((await withoutImages.describe()).capabilities.imageInput, false);
  const s1 = await withoutImages.createConversation();
  const linkReply = await withoutImages.run(s1.id, 'See attached spec', {
    inputBlocks: [
      { type: 'text', text: 'See attached spec' },
      {
        type: 'resource_link',
        uri: 'file:///tmp/spec.md',
        name: 'spec.md',
        mimeType: 'text/markdown',
      },
    ],
  });
  assert.equal(linkReply.status, 'completed');
  assert.deepEqual(JSON.parse(linkReply.text), [
    {
      type: 'resource_link',
      name: 'spec.md',
      uri: 'file:///tmp/spec.md',
      mimeType: 'text/markdown',
    },
  ]);

  const blockedImage = await withoutImages.run(s1.id, 'See image', {
    inputBlocks: [
      { type: 'text', text: 'See image' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  });
  assert.equal(blockedImage.status, 'failed');
  assert.equal(blockedImage.failureReason, 'image_input_unsupported');

  const withImages = fixture(t, 'test-acp', {
    env: { ...process.env, ACP_FIXTURE_IMAGE: '1' },
  });
  assert.equal((await withImages.describe()).capabilities.imageInput, true);
  const s2 = await withImages.createConversation();
  const imageReply = await withImages.run(s2.id, 'See image', {
    inputBlocks: [
      { type: 'text', text: 'See image' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  });
  assert.equal(imageReply.status, 'completed');
  assert.deepEqual(JSON.parse(imageReply.text), [
    { type: 'image', mimeType: 'image/png', bytes: 'iVBORw0KGgo='.length },
  ]);
});
