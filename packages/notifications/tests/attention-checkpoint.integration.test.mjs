import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAttentionReader } from '../dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
  principalId: 'owner',
  requestId: 'attention',
  traceId: 'attention',
};
const main = { conversationId: 'main', title: 'Main', purpose: 'main' };
const side = { conversationId: 'side', title: 'Side', purpose: 'history' };

function snapshot(cursor, conversations = [main]) {
  return { cursor, conversations, turns: [], messages: [], runtimeRuns: [] };
}

function addRun(input, id, { conversation = main, seq, state = 'succeeded', approval } = {}) {
  const { conversationId } = conversation;
  const messageId = 'input-' + id;
  const start = Date.UTC(2026, 10, 4, 10);
  const at = new Date(start + (seq + 1) * 60_000).toISOString();
  input.messages.push({
    messageId,
    conversationId,
    role: 'user',
    seq,
    text: 'Input ' + id,
    createdAt: new Date(start + seq * 60_000).toISOString(),
  });
  input.turns.push({
    turnId: 'turn-' + id,
    conversationId,
    messageId,
    runId: id,
    state,
    updatedAt: at,
  });
  input.runtimeRuns.push({
    run: {
      runId: id,
      conversationId,
      trigger: { kind: 'human', messageId },
      status: state,
      endedAt: at,
      messages:
        state === 'succeeded'
          ? [{ role: 'assistant', content: [{ type: 'text', text: 'Reply ' + id }] }]
          : [],
    },
    events: approval
      ? [{ type: 'approval_required', approvalRef: approval, request: { id: approval } }]
      : [],
  });
}

async function fixture(t, initial) {
  const directory = await mkdtemp(join(tmpdir(), 'hh-attention-checkpoint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  let current = { full: initial };
  const conversations = {
    async syncCursor(received) {
      assert.equal(received, context);
      return current.full.cursor;
    },
    async attentionInput(received, checkpoint) {
      assert.equal(received, context);
      calls.push(checkpoint?.cursor ?? 'baseline');
      return checkpoint && current.delta
        ? { input: current.delta, reset: false }
        : { input: current.full, reset: true };
    },
  };
  const reader = createAttentionReader(conversations, directory);
  async function checkpointPath() {
    const [name] = await readdir(directory);
    return join(directory, name);
  }
  return {
    calls,
    next(full, delta) {
      current = { full, delta };
    },
    read: () => reader(context),
    readerAfterRestart: () => createAttentionReader(conversations, directory)(context),
    checkpointPath,
    async checkpoint() {
      return JSON.parse(await readFile(await checkpointPath(), 'utf8'));
    },
  };
}

const keys = (result) => result.items.map(({ key }) => key);

test('a stable cursor reuses the stored checkpoint after restart', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'one', { seq: 1 });
  const f = await fixture(t, first);
  const before = await f.read();
  assert.deepEqual(keys(before), ['result:one']);
  assert.deepEqual(await f.readerAfterRestart(), before);
  assert.deepEqual(f.calls, ['baseline']);
  const stored = await f.checkpoint();
  assert.equal(stored.cursor, 'stream:1');
  assert.equal(stored.turns.length, 1);
  assert.doesNotMatch(JSON.stringify(stored), /Input one|runtimeRuns/);
});

test('cached summaries and side chat titles cut through emoji remain readable after restart', async (t) => {
  const first = snapshot('stream:1', [side]);
  addRun(first, 'one', { seq: 1, conversation: side });
  const f = await fixture(t, first);
  await f.read();
  const stored = await f.checkpoint();
  const prefix = 'a'.repeat(239);
  stored.turns[0].result.summary = (prefix + '😀').slice(0, 240);
  stored.conversations[0].title = 'Side\ud83d';
  await writeFile(await f.checkpointPath(), JSON.stringify(stored));
  const [item] = (await f.readerAfterRestart()).items;
  assert.equal(item.summary, prefix);
  assert.equal(item.presentation.conversationTitle, 'Side');
  assert.equal(item.sourceLabel, '旁聊：Side');
  assert.deepEqual(f.calls, ['baseline']);
});

test('a pruned legacy turn sharing a sequence rebuilds the original tie order', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'older', { seq: 1, state: 'cancelled' });
  addRun(first, 'last', { seq: 1, state: 'failed' });
  const f = await fixture(t, first);
  assert.deepEqual(keys(await f.read()), ['failed:last']);
  assert.deepEqual(
    (await f.checkpoint()).turns.map(({ turnId }) => turnId),
    ['turn-last'],
  );

  const full = { ...first, cursor: 'stream:2' };
  const delta = snapshot(full.cursor, []);
  addRun(delta, 'older', { seq: 1, state: 'cancelled' });
  f.next(full, delta);

  const rebuilt = await f.read();
  assert.equal(rebuilt.cursor, full.cursor);
  assert.deepEqual(keys(rebuilt), ['failed:last']);
  assert.deepEqual(f.calls, ['baseline', 'stream:1', 'baseline']);
});

test('the same sequence in a different conversation needs no baseline rebuild', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'main-failure', { seq: 1, state: 'failed' });
  const f = await fixture(t, first);
  await f.read();

  const full = snapshot('stream:2', [main, side]);
  addRun(full, 'main-failure', { seq: 1, state: 'failed' });
  addRun(full, 'side-reply', { conversation: side, seq: 1 });
  const delta = snapshot(full.cursor, [side]);
  addRun(delta, 'side-reply', { conversation: side, seq: 1 });
  f.next(full, delta);

  const result = await f.read();
  assert.deepEqual(keys(result), ['failed:main-failure', 'result:side-reply']);
  assert.equal(result.items[1].conversationId, 'side');
  assert.deepEqual(f.calls, ['baseline', 'stream:1']);
});

test('updating an existing turn at a shared sequence keeps the stored tie order', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'older', { seq: 1, state: 'running' });
  addRun(first, 'last', { seq: 1, state: 'failed' });
  const f = await fixture(t, first);
  assert.equal((await f.read()).runningCount, 1);

  const full = snapshot('stream:2');
  addRun(full, 'older', { seq: 1, state: 'cancelled' });
  addRun(full, 'last', { seq: 1, state: 'failed' });
  const delta = snapshot(full.cursor, []);
  addRun(delta, 'older', { seq: 1, state: 'cancelled' });
  f.next(full, delta);

  const result = await f.read();
  assert.equal(result.runningCount, 0);
  assert.deepEqual(keys(result), ['failed:last']);
  assert.deepEqual(f.calls, ['baseline', 'stream:1']);
});

test('a delta that removes a visible result backfills the oldest retained position', async (t) => {
  const first = snapshot('stream:1');
  for (let seq = 1; seq <= 21; seq++) addRun(first, String(seq), { seq });
  const f = await fixture(t, first);
  const before = await f.read();
  assert.equal(before.items.length, 20);
  assert.equal(before.items.at(-1).key, 'result:2');

  const full = snapshot('stream:2');
  for (let seq = 1; seq <= 21; seq++) {
    addRun(full, String(seq), { seq, state: seq === 19 ? 'cancelled' : 'succeeded' });
  }
  const delta = snapshot(full.cursor, []);
  addRun(delta, '19', { seq: 19, state: 'cancelled' });
  f.next(full, delta);

  const result = await f.read();
  assert.equal(result.items.length, 20);
  assert.equal(result.items[0].key, 'result:21');
  assert.equal(result.items.at(-1).key, 'result:1');
  assert.ok(!keys(result).includes('result:19'));
  assert.deepEqual(f.calls, ['baseline', 'stream:1', 'baseline']);
});

test('newer results displace old ones by delta without a baseline read', async (t) => {
  const first = snapshot('stream:1');
  for (let seq = 1; seq <= 20; seq++) addRun(first, String(seq), { seq });
  const f = await fixture(t, first);
  await f.read();

  const full = { ...structuredClone(first), cursor: 'stream:2' };
  addRun(full, '21', { seq: 21 });
  const delta = snapshot(full.cursor, []);
  addRun(delta, '21', { seq: 21 });
  f.next(full, delta);

  const result = await f.read();
  assert.equal(result.items.length, 20);
  assert.equal(result.items[0].key, 'result:21');
  assert.equal(result.items.at(-1).key, 'result:2');
  assert.deepEqual(f.calls, ['baseline', 'stream:1']);
});

test('a reset replaces saved results instead of combining different streams', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'old', { seq: 1 });
  const f = await fixture(t, first);
  await f.read();

  const full = snapshot('replacement:1');
  addRun(full, 'new', { seq: 1 });
  f.next(full);

  const result = await f.read();
  assert.equal(result.cursor, full.cursor);
  assert.deepEqual(keys(result), ['result:new']);
  assert.deepEqual(f.calls, ['baseline', 'stream:1']);
  assert.deepEqual(await f.readerAfterRestart(), result);
});

test('an unresolved approval refreshes even at the same cursor', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'waiting', { seq: 1, state: 'awaiting_approval', approval: 'first' });
  const f = await fixture(t, first);
  assert.deepEqual(keys(await f.read()), ['approval:waiting:first']);

  const full = snapshot(first.cursor);
  addRun(full, 'waiting', { seq: 1, state: 'awaiting_approval', approval: 'second' });
  const delta = snapshot(full.cursor, []);
  addRun(delta, 'waiting', { seq: 1, state: 'awaiting_approval', approval: 'second' });
  f.next(full, delta);
  assert.deepEqual(keys(await f.read()), ['approval:waiting:second']);
  assert.deepEqual(f.calls, ['baseline', 'stream:1']);
});

test('corrupt checkpoint content is replaced by a fresh projection', async (t) => {
  const first = snapshot('stream:1');
  addRun(first, 'one', { seq: 1 });
  const f = await fixture(t, first);
  await f.read();
  await writeFile(await f.checkpointPath(), 'corrupt fixture');

  assert.deepEqual(keys(await f.readerAfterRestart()), ['result:one']);
  assert.deepEqual(f.calls, ['baseline', 'baseline']);
  assert.equal((await f.checkpoint()).cursor, first.cursor);
});

test('a full-size result window still rebuilds when its oldest result moves backward', async (t) => {
  const first = snapshot('stream:1');
  for (let seq = 1; seq <= 21; seq++) addRun(first, String(seq), { seq });
  const f = await fixture(t, first);
  assert.equal(keys(await f.read()).at(-1), 'result:2');

  const full = snapshot('stream:2');
  addRun(full, 'imported', { seq: 0 });
  for (let seq = 1; seq <= 21; seq++) {
    addRun(full, String(seq), { seq, state: seq === 19 ? 'cancelled' : 'succeeded' });
  }
  const delta = snapshot(full.cursor, []);
  addRun(delta, 'imported', { seq: 0 });
  addRun(delta, '19', { seq: 19, state: 'cancelled' });
  f.next(full, delta);

  const result = await f.read();
  assert.equal(result.items.length, 20);
  assert.equal(result.items.at(-1).key, 'result:1');
  assert.ok(!keys(result).includes('result:imported'));
  assert.deepEqual(f.calls, ['baseline', 'stream:1', 'baseline']);
});
