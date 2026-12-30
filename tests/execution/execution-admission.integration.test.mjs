import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createExecutionService } from '../../packages/execution/dist/index.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const ctx = {
  scope: { tenantId: 'test', accountId: 'account', agentId: 'pa' },
  principalId: 'owner',
  requestId: 'request',
  traceId: 'trace',
};
async function waitFor(check) {
  for (let i = 0; i < 500; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('Timed out waiting for execution');
}

async function fixture(t, maxConcurrentRuns) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hh-admission-'));
  const storage = await openSqliteStorage({ dataRoot });
  const starts = [],
    events = [],
    gates = new Map();
  let peak = 0;
  const adapter = {
    async send({ runtimeSessionId: id }) {
      starts.push(id);
      gates.set(id, Promise.withResolvers());
      peak = Math.max(peak, gates.size);
      return { nativeRunId: id };
    },
    async *observe({ nativeRunId }) {
      const state = await gates.get(nativeRunId).promise;
      gates.delete(nativeRunId);
      yield { type: 'terminal', nativeRunId, state, sequence: 1 };
    },
    async interrupt({ nativeRunId }) {
      gates.get(nativeRunId)?.resolve('cancelled');
      return { status: 'accepted' };
    },
    async reconcile() {
      return { state: 'succeeded' };
    },
  };
  const options = {
    maxConcurrentRuns,
    storage,
    runtimes: { list: () => [{ profileId: 'local' }], acquire: async () => adapter },
    onEvent: async (_, owner, id, event) =>
      events.push([owner.conversationId, event.state, event.failureReason]),
  };
  const execution = createExecutionService(options);
  t.after(async () => {
    for (const gate of gates.values()) gate.resolve('cancelled');
    await execution.close();
    await storage.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  function submit(id, priority = 'background', extra = {}, context = ctx) {
    const owner = { kind: 'conversation', conversationId: id };
    return execution.submit(context, {
      owner,
      priority,
      runtimeProfileId: 'local',
      runtimeSessionId: id,
      idempotencyKey: id,
      context: { scope: context.scope, owner, ...extra },
    });
  }
  return {
    execution,
    starts,
    submit,
    events,
    options,
    adapter,
    peak: () => peak,
    finish: (id, state = 'succeeded') => gates.get(id).resolve(state),
  };
}

test(
  '20 interactive conversations share the default limit across principals',
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    const ids = Array.from({ length: 20 }, (_, i) => String(i));
    const runs = [];
    for (const id of ids)
      runs.push(await f.submit(id, 'interactive', {}, { ...ctx, principalId: 'user-' + id }));
    await waitFor(() => f.starts.length >= 4);
    t.diagnostic('peak active sends before any completion = ' + f.peak());
    assert.equal(f.peak(), 4);
    const states = await Promise.all(
      runs.map((r, i) => f.execution.get({ ...ctx, principalId: 'user-' + i }, r.runId)),
    );
    assert.equal(states.filter((r) => r.state === 'queued').length, 16);
    for (const [i, id] of ids.entries()) {
      await waitFor(() => f.starts.length > i);
      assert.equal(f.starts[i], id);
      f.finish(id);
    }
    await waitFor(() => f.execution.isIdle());
    assert.equal(f.peak(), 4);
    assert.equal(f.events.length, 20);
  },
);

test('a user overtakes background work, with FIFO and a bounded burst under contention', async (t) => {
  const f = await fixture(t, 1);
  await f.submit('active');
  await f.submit('bg1');
  await f.submit('bg2');
  for (let i = 1; i <= 5; i++) await f.submit('u' + i, 'interactive');
  const order = ['active', 'u1', 'u2', 'u3', 'bg1', 'u4', 'u5', 'bg2'];
  for (const [i, id] of order.entries()) {
    await waitFor(() => f.starts.length > i);
    assert.equal(f.starts[i], id);
    f.finish(id);
  }
  await waitFor(() => f.execution.isIdle());
  t.diagnostic(f.starts.join(' -> '));
});

test('queued work can be cancelled or expire without a send, even while all slots are busy', async (t) => {
  const f = await fixture(t, 1);
  await f.submit('active');
  const queued = await f.submit('queued');
  assert.equal((await f.submit('queued')).runId, queued.runId);
  await assert.rejects(
    f.execution.cancel({ ...ctx, principalId: 'other' }, queued.runId),
    /forbidden/,
  );
  assert.equal((await f.execution.cancel(ctx, queued.runId)).state, 'cancelled');
  const timed = await f.submit('late', 'background', { latestStartAt: Date.now() + 25 });
  await waitFor(async () => (await f.execution.get(ctx, timed.runId)).state === 'cancelled');
  assert.deepEqual(f.events, [
    ['queued', 'cancelled', undefined],
    ['late', 'cancelled', 'background_start_expired'],
  ]);
  f.finish('active');
  await waitFor(() => f.execution.isIdle());
  assert.deepEqual(f.starts, ['active']);
  assert.equal((await f.submit('queued')).state, 'cancelled');
});

test('a disconnected handle holds its slot until reconciliation confirms a terminal state', async (t) => {
  const f = await fixture(t, 1);
  const run = await f.submit('offline');
  await f.submit('next');
  f.adapter.reconcile = async () => ({ state: 'unknown_outcome' });
  f.finish('offline', 'unknown_outcome');
  await waitFor(async () => (await f.execution.get(ctx, run.runId)).state === 'unknown_outcome');
  assert.equal((await f.execution.reconcile(ctx, run.runId)).state, 'unknown_outcome');
  assert.deepEqual(f.starts, ['offline']);
  f.adapter.reconcile = async () => ({ state: 'succeeded' });
  await Promise.all([f.execution.reconcile(ctx, run.runId), f.execution.reconcile(ctx, run.runId)]);
  await waitFor(() => f.starts.length === 2);
  f.finish('next');
  await waitFor(() => f.execution.isIdle());
  assert.deepEqual(f.starts, ['offline', 'next']);
});

test('shutdown withdraws queued work before interrupting active runs', async (t) => {
  const f = await fixture(t, 1);
  await f.submit('active');
  await waitFor(() => f.starts.length === 1);
  const queued = await f.submit('pending', 'interactive');
  await f.execution.close();
  assert.deepEqual(f.starts, ['active']);
  const reopened = createExecutionService(f.options);
  assert.equal((await reopened.get(ctx, queued.runId)).state, 'cancelled');
  await reopened.close();
});

test('failure before native send releases the slot for the next run', async (t) => {
  const f = await fixture(t, 1);
  let first = true;
  f.options.runtimes.acquire = async () => {
    if (first) {
      first = false;
      throw new Error('not available');
    }
    return f.adapter;
  };
  const failed = await f.submit('failed');
  await f.submit('next');
  await waitFor(() => f.starts.length === 1);
  assert.equal((await f.execution.get(ctx, failed.runId)).state, 'failed');
  assert.deepEqual(f.starts, ['next']);
  f.finish('next');
  await waitFor(() => f.execution.isIdle());
});

test('a user starts during a background flood without waiting for a completion', async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 20; i++) await f.submit('bg' + i);
  const user = await f.submit('user', 'interactive');
  await waitFor(() => f.starts.length === 4);
  t.diagnostic('started before any completion: ' + f.starts.join(', '));
  assert.deepEqual(f.starts, ['bg0', 'bg1', 'bg2', 'user']);
  assert.equal((await f.execution.get(ctx, user.runId)).state, 'starting');
  f.finish('user');
  await waitFor(() => f.events.length === 1);
  await f.submit('second', 'interactive');
  await waitFor(() => f.starts.length === 5);
  assert.equal(f.starts[4], 'second');
  f.finish('bg0');
  await waitFor(() => f.starts.length === 6);
  assert.equal(f.starts[5], 'bg3');
  f.finish('second');
  for (let i = 1; i < 20; i++) {
    await waitFor(() => f.starts.includes('bg' + i));
    f.finish('bg' + i);
  }
  await waitFor(() => f.execution.isIdle());
  assert.deepEqual(
    f.starts.filter((id) => id.startsWith('bg')),
    Array.from({ length: 20 }, (_, i) => 'bg' + i),
  );
  assert.equal(f.events.filter(([, state]) => state === 'succeeded').length, 22);
  assert.equal(f.peak(), 4);
});

test('a confirmed run releases its place even if the old observer is still cleaning up', async (t) => {
  const f = await fixture(t, 1);
  const cleaning = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const observe = f.adapter.observe;
  f.adapter.observe = async function* (handle) {
    yield* observe(handle);
    if (handle.nativeRunId === 'offline') {
      cleaning.resolve();
      await finish.promise;
    }
  };
  try {
    const first = await f.submit('offline');
    await f.submit('next');
    await waitFor(() => f.starts.length === 1);
    f.finish('offline', 'unknown_outcome');
    await cleaning.promise;
    assert.equal((await f.execution.reconcile(ctx, first.runId)).state, 'succeeded');
    await waitFor(() => f.starts.length === 2);
    await f.submit('last');
    finish.resolve();
    f.finish('next');
    await waitFor(() => f.starts.length === 3);
    f.finish('last');
    await waitFor(() => f.execution.isIdle());
    assert.deepEqual(f.starts, ['offline', 'next', 'last']);
    assert.equal(f.peak(), 1);
  } finally {
    finish.resolve();
  }
});

for (const status of ['accepted', 'not_supported']) {
  test(`cancelling during send waits for the original result even when interrupt returns ${status}`, async (t) => {
    const f = await fixture(t, 1);
    const sent = Promise.withResolvers();
    const receipt = Promise.withResolvers();
    const send = f.adapter.send;
    const interrupted = [];
    const observing = Promise.withResolvers();
    const observe = f.adapter.observe;
    f.adapter.observe = async function* (handle) {
      observing.resolve();
      yield* observe(handle);
    };
    f.adapter.send = async (input) => {
      const handle = await send(input);
      sent.resolve();
      await receipt.promise;
      return handle;
    };
    f.adapter.interrupt = async (handle) => {
      interrupted.push(handle.nativeRunId);
      // An adapter may report its control receipt through the event stream.
      await observing.promise;
      return { status };
    };
    const first = await f.submit('sending');
    await sent.promise;
    try {
      await f.submit('waiting');
      const result = await f.execution.cancel(ctx, first.runId);
      assert.equal(result.state, 'cancelling');
      assert.deepEqual(f.starts, ['sending']);
    } finally {
      receipt.resolve();
    }
    await waitFor(() => interrupted.length > 0);
    await observing.promise;
    assert.deepEqual(interrupted, ['sending']);
    assert.deepEqual(f.starts, ['sending']);
    const outcome = status === 'accepted' ? 'cancelled' : 'succeeded';
    f.finish('sending', outcome);
    await waitFor(() => f.starts.length === 2);
    f.finish('waiting');
    await waitFor(() => f.execution.isIdle());
    assert.equal((await f.execution.get(ctx, first.runId)).state, outcome);
    assert.deepEqual(
      f.events.map(([id, state]) => [id, state]),
      [
        ['sending', outcome],
        ['waiting', 'succeeded'],
      ],
    );
  });
}
