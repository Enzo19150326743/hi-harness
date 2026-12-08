import { testDirectory } from '../support/test-directory.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createRuntimeConversationService } from '../../packages/conversations/dist/index.js';
import { startGateway } from '../../packages/gateway/dist/index.js';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';
import { ChannelError } from '../../packages/contracts/dist/index.js';

const owner = {
  scope: { tenantId: 'tenant', accountId: 'alice', agentId: 'default' },
  principalId: 'alice',
  requestId: 'integration',
  traceId: 'integration',
};
const profile = { profileId: 'codex', kind: 'codex', hostId: 'local', defaultPermission: 'auto' };
async function directory(t) {
  const root = await testDirectory('hh-runtime-integration-');

  return root;
}
async function eventually(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('integration condition timed out');
}
function fakeRuntimes({
  approvals = false,
  unknown = false,
  wakeFailure = false,
  shutdown,
  persisted,
} = {}) {
  const approval = Promise.withResolvers();
  const calls = [];
  const sessions = [];
  const adapter = {
    capabilities: async () => ({
      kind: 'codex',
      version: 'fixture',
      supportsResume: false,
      supportsSteer: false,
      supportsInterrupt: true,
      supportsToolBridge: true,
      promptModes: ['append'],
      enforcement: 'cooperative',
    }),
    async createSession(input) {
      sessions.push(input);
      return {
        runtimeSessionId: randomUUID(),
        nativeSessionId: randomUUID(),
        kind: 'codex',
        state: 'ready',
      };
    },
    async send(input) {
      calls.push(input);
      return {
        runId: input.runId,
        attemptId: input.attemptId,
        nativeRunId: randomUUID(),
        nativeSessionId: input.runtimeSessionId,
      };
    },
    async *observe(handle) {
      let sequence = 0;
      const event = (value) => ({
        nativeRunId: handle.nativeRunId,
        sequence: ++sequence,
        ...value,
      });
      yield event({ type: 'started' });
      if (shutdown) {
        await approval.promise;
        yield event({ type: 'terminal', state: shutdown });
        return;
      }
      yield event({ type: 'tool_started', callId: 'tool', name: 'goals_list' });
      if (approvals && calls.length === 1) {
        yield event({
          type: 'approval_required',
          approvalRef: 'approval',
          request: {
            id: 'approval',
            source: 'native',
            scope: 'run',
            continuation: 'same-run',
            kind: 'tool',
            details: {},
          },
        });
        await approval.promise;
        yield event({ type: 'approval_resolved', approvalRef: 'approval', decision: 'allow' });
      }
      yield event({ type: 'tool_completed', callId: 'tool', name: 'goals_list', failed: false });
      yield event({ type: 'text', text: 'checking', mode: 'replace', itemId: 'progress' });
      yield event({ type: 'text', text: 'answer', mode: 'replace', itemId: 'answer' });
      yield event({
        type: 'terminal',
        state:
          wakeFailure && calls.length === 1
            ? 'failed'
            : unknown && calls.length === 1
              ? 'unknown_outcome'
              : 'succeeded',
        ...(wakeFailure && calls.length === 1 ? { failureReason: 'runtime_wake_interrupted' } : {}),
      });
    },
    respondApproval(_handle, id, decision) {
      assert.equal(id, 'approval');
      assert.equal(decision, 'allow');
      approval.resolve();
    },
    ...(persisted && { reconcilePersisted: async () => persisted }),
    reconcile: async () => ({
      state: unknown && calls.length === 1 ? 'unknown_outcome' : 'succeeded',
    }),
    interrupt: async () => {
      approval.resolve();
      return { status: 'accepted' };
    },
    closeSession: async () => {},
  };
  const runtimes = {
    calls,
    sessions,
    approval,
    list: () => [profile],
    historySources: () => runtimes.list(),
    acquire: async () => adapter,
    capabilities: adapter.capabilities,
    release: async () => {},
    close: async () => {},
    definition: async () => ({ systemPrompt: '', version: '2', tools: [] }),
    recordNativeHook: async () => {},
  };
  return runtimes;
}

test('onboarding selection lists every Agent without acquiring runtime capabilities', async (t) => {
  const storage = await openSqliteStorage({ dataRoot: await directory(t) });
  const runtimes = fakeRuntimes();
  const kinds = ['codex', 'pi', 'openclaw', 'opencode', 'claude-code'];
  runtimes.list = () => kinds.map((kind) => ({ profileId: kind, kind, hostId: 'local' }));
  let starts = 0;
  runtimes.acquire = runtimes.capabilities = async () => {
    starts++;
    throw Error('must not start');
  };
  const bundle = createRuntimeConversationService({ storage, runtimes, runtimeProfileId: 'codex' });
  t.after(async () => {
    await bundle.close();
    await storage.close();
  });
  for (const kind of kinds) {
    const rows = await bundle.chat.profiles(owner, kind, 'selection');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, kind);
    assert.equal(rows[0].capabilities, undefined);
  }
  assert.equal(starts, 0);
});

test('Pi can be selected when default model discovery is temporarily unavailable', async (t) => {
  const storage = await openSqliteStorage({ dataRoot: await directory(t) });
  const runtimes = fakeRuntimes();
  runtimes.list = () => [profile, { profileId: 'pi', kind: 'pi', hostId: 'local' }];
  const bundle = createRuntimeConversationService({
    storage,
    runtimes,
    runtimeProfileId: 'codex',
    async defaultModel() {
      throw new ChannelError('unavailable');
    },
  });
  t.after(async () => {
    await bundle.close();
    await storage.close();
  });

  const selected = await bundle.chat.main(owner, 'pi');
  assert.equal(selected.profileId, 'pi');
  assert.equal(selected.model, undefined);
  assert.equal(runtimes.sessions.length, 0);
  assert.equal((await bundle.conversations.main(owner)).runtimeProfileId, 'pi');
  await assert.rejects(bundle.chat.main(owner, 'codex'), { code: 'unavailable' });
  const deferred = await bundle.chat.selectRuntime(owner, selected.conversationId, {
    profileId: 'codex',
    model: null,
  });
  assert.equal(deferred.profileId, 'codex');
  assert.equal(deferred.model, undefined);
  assert.equal(runtimes.sessions.length, 0);
  assert.equal((await bundle.conversations.main(owner)).runtimeProfileId, 'codex');
});

test('Nest HTTP and WS project one durable queue through Runtime tools, approval and two serial runs', async (t) => {
  const storage = await openSqliteStorage({ dataRoot: await directory(t) });
  const runtimes = fakeRuntimes({ approvals: true });
  const bundle = createRuntimeConversationService({
    storage,
    runtimes,
    runtimeProfileId: 'codex',
    pollIntervalMs: 10,
  });
  const gateway = await startGateway(
    { host: '127.0.0.1', port: 0, syncIntervalMs: 10 },
    {
      conversations: bundle.conversations,
      services: { conversations: bundle.chat, runtimes },
      authenticate: async (token) => {
        assert.equal(token, 'test');
        return owner;
      },
      status: { protocolVersion: 1, persistence: 'sqlite', execution: 'external' },
    },
  );
  t.after(async () => {
    runtimes.approval.resolve();
    await gateway.close();
    await bundle.close();
    await storage.close();
  });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(gateway.url + path, {
      method,
      headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    assert.ok(response.ok, `HTTP ${response.status} ${path}`);
    return response.json();
  };
  const chat = await request('/v1/chat/conversations/main', 'POST', { profileId: 'codex' });
  const desktopSnapshots = [];
  let desktopGets = 0;
  const sdk = createGatewayClient({ baseUrl: gateway.url, token: 'test' });
  const desktop = createChatClient({
    request: (path, method = 'GET', body) => {
      desktopGets++;
      return request(path, method, body);
    },
    connect: (options) => sdk.connect(options),
  });
  t.after(() => desktop.close());
  desktop.watch(chat.conversationId, {
    onState() {},
    onSnapshot: (snapshot) => desktopSnapshots.push(snapshot),
  });
  await eventually(() => desktopSnapshots.length > 0);
  assert.equal((await request('/v1/conversations/main')).conversationId, chat.conversationId);
  const ws = new WebSocket(gateway.url.replace('http:', 'ws:') + '/v1/sync');
  const messages = [];
  ws.addEventListener('message', (event) => messages.push(JSON.parse(event.data)));
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  t.after(() => ws.close());
  ws.send(JSON.stringify({ type: 'auth', token: 'test' }));
  await eventually(() => messages.some((event) => event.type === 'snapshot'));
  const path = '/v1/conversations/' + chat.conversationId;
  const first = await request(path + '/messages', 'POST', {
    clientMessageId: 'first',
    text: 'one',
  });
  await request('/v1/chat/conversations/' + chat.conversationId + '/messages', 'POST', {
    clientMessageId: 'second',
    text: 'two',
  });
  const repeated = await request(path + '/messages', 'POST', {
    clientMessageId: 'first',
    text: 'one',
  });
  assert.equal(repeated.turn.turnId, first.turn.turnId);
  await eventually(() => desktopSnapshots.at(-1)?.status === 'awaiting_approval');
  assert.ok(desktopSnapshots.at(-1).events.some((row) => row.event.type === 'tool_started'));
  assert.equal(runtimes.calls.length, 1);
  await request('/v1/chat/conversations/' + chat.conversationId + '/approvals', 'POST', {
    approvalId: 'approval',
    decision: 'allow',
  });
  await eventually(async () =>
    (await bundle.conversations.snapshot(owner)).turns.every((turn) => turn.state === 'succeeded'),
  );
  assert.equal(runtimes.calls.length, 2);
  const snapshot = await bundle.conversations.snapshot(owner);
  assert.deepEqual(
    snapshot.messages
      .filter((message) => message.role === 'assistant')
      .map((message) => message.text),
    ['answer', 'answer'],
  );
  const records = snapshot.runtimeRuns.map((detail) => detail.run);
  assert.ok(
    records.every((run) =>
      run.messages.some((m) => m.content.some((c) => c.type === 'tool_result')),
    ),
  );
  const sequences = records.flatMap((run) => run.messages.map((message) => message.seq));
  assert.equal(new Set(sequences).size, sequences.length);
  assert.ok(
    Math.min(...records[1].messages.map((m) => m.seq)) >
      Math.max(...records[0].messages.map((m) => m.seq)),
  );
  await eventually(() =>
    messages.some(
      (event) =>
        event.type === 'change' &&
        event.change.type === 'run.updated' &&
        event.change.runId &&
        snapshot.runtimeRuns.some(
          (detail) => detail.run.runId === event.change.runId && detail.run.status === 'succeeded',
        ),
    ),
  );
  const foreign = { ...owner, scope: { ...owner.scope, agentId: 'other' } };
  assert.equal(await bundle.chat.get(foreign, chat.conversationId), null);
  await eventually(
    () =>
      desktopSnapshots.at(-1)?.runs?.length === 2 &&
      desktopSnapshots.at(-1).runs.every((run) => run.status === 'succeeded'),
  );
  assert.equal(
    desktopSnapshots.at(-1).messages.filter((message) => message.role === 'assistant').length,
    0,
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  const original = desktopSnapshots.at(-1).messages.find((message) => message.text === 'one');
  const sources = await desktop.chatEvidenceSources([original.id, original.id, randomUUID()]);
  assert.equal(sources.length, 1);
  const [source] = sources;
  assert.equal(source.messageId, original.id);
  assert.equal(source.preview, 'one');
  assert.equal(source.conversationId, chat.conversationId);
  assert.equal(source.createdAt, original.createdAt);
  const anchored = await desktop.get(source.conversationId, 200, {
    beforeSeq: source.seq + 1,
    paged: true,
    source: 'conversation',
  });
  assert.ok(anchored.messages.some((message) => message.id === original.id));
  assert.deepEqual(
    await bundle.chat.chatEvidenceSources(
      { ...owner, scope: { ...owner.scope, agentId: 'another' } },
      [original.id],
    ),
    [],
  );
  assert.deepEqual(
    await bundle.chat.chatEvidenceSources({ ...owner, principalId: 'another' }, [original.id]),
    [],
  );
  assert.deepEqual(await desktop.chatEvidenceSources([randomUUID()]), []);
  const idleGets = desktopGets;
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(desktopGets, idleGets, 'idle desktop does not poll HTTP');
});

test('a wake-interrupted user task continues automatically and delivers the final answer', async (t) => {
  const storage = await openSqliteStorage({ dataRoot: await directory(t) });
  const runtimes = fakeRuntimes({ wakeFailure: true });
  const bundle = createRuntimeConversationService({
    storage,
    runtimes,
    runtimeProfileId: 'codex',
    pollIntervalMs: 10,
  });
  t.after(async () => {
    await bundle.close();
    await storage.close();
  });
  const { conversationId } = await bundle.chat.main(owner, 'codex');
  await bundle.chat.append(owner, {
    conversationId,
    clientMessageId: 'only-request',
    text: 'finish my task',
  });
  await eventually(async () => {
    const chat = await bundle.chat.get(owner, conversationId);
    return (
      chat.status === 'succeeded' &&
      chat.messages.some((m) => m.role === 'assistant' && m.text === 'answer')
    );
  });
  assert.equal(runtimes.calls.length, 2);
  const snapshot = await bundle.chat.get(owner, conversationId);
  assert.equal(snapshot.messages.filter((m) => m.role === 'user').length, 1);
});

for (const [shutdown, persisted] of [
  ['unknown_outcome', { state: 'succeeded', text: 'original reply' }],
  ['unknown_outcome', { state: 'succeeded', text: '' }],
  ['unknown_outcome', { state: 'unknown_outcome' }],
  ['cancelled', undefined],
]) {
  test(
    'restart recovers a user reply once: ' + (persisted?.text || persisted?.state || shutdown),
    async (t) => {
      const dataRoot = await directory(t);
      const storage = await openSqliteStorage({ dataRoot });
      const before = fakeRuntimes({ shutdown });
      const original = createRuntimeConversationService({
        storage,
        runtimes: before,
        runtimeProfileId: 'codex',
        pollIntervalMs: 10,
      });
      const { conversationId } = await original.chat.main(owner, 'codex');
      try {
        await original.chat.append(owner, {
          conversationId,
          clientMessageId: 'original',
          text: 'finish the task',
        });
        await eventually(
          async () => (await original.chat.get(owner, conversationId)).status === 'running',
        );
      } finally {
        await original.close();
        await storage.close();
      }
      const after = fakeRuntimes({ persisted });
      const db = await openSqliteStorage({ dataRoot });
      const restored = createRuntimeConversationService({
        storage: db,
        runtimes: after,
        runtimeProfileId: 'codex',
        pollIntervalMs: 10,
      });
      t.after(async () => {
        await restored.close();
        await db.close();
      });
      await restored.conversations.resume(owner);
      await eventually(
        async () => (await restored.chat.get(owner, conversationId)).status === 'succeeded',
      );
      await restored.conversations.resume(owner);
      const snapshot = await restored.chat.get(owner, conversationId);
      assert.deepEqual(
        snapshot.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
        [persisted?.text || 'answer'],
      );
      assert.equal(after.calls.length, persisted?.text ? 0 : 1);
      assert.equal(snapshot.messages.filter((m) => m.role === 'user').length, 1);
    },
  );
}
