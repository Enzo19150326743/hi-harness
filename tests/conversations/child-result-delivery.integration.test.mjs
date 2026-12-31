import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationError } from '@hi-harness/contracts';
import { createHarnessRuntime, runHarnessInference } from '@hi-harness/execution';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { createRuntimeHost } from '../../apps/runtime-service/dist/harnesses.js';
import { createSubagentResults } from '../../apps/runtime-service/dist/bootstrap/conversations/subagent-results.js';
import { createWorkspaceReader } from '../../apps/runtime-service/dist/bootstrap/workspace-read.js';
import { createWorkspaceReadToolService } from '../../packages/tools/dist/index.js';
const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
  principalId: 'a',
  requestId: 'test',
  traceId: 'test',
};
async function fixture(t) {
  const directory = await mkdtemp(tmpdir() + '/hh-subagent-');
  const storage = await openSqliteStorage({ dataRoot: directory });
  const queue = createConversationService({
    storage,
    runtimeProfileId: 'test',
    authorizeDispatch: async () => {},
  });
  const main = await queue.main(context);
  let result = null;
  let bridge;
  const options = {
    storage,
    conversations: queue,
    directory: directory + '/results',
    runtimes: { readSubagentResult: async () => result },
    onError: () => {},
  };
  bridge = createSubagentResults(options);
  const tool = createWorkspaceReadToolService({
    read: createWorkspaceReader({
      workspace: async () => directory + '/pa',
      goals: storage.goals,
      goalsRoot: directory + '/goals',
      subagentResultsRoot: options.directory,
    }),
  });
  t.after(async () => {
    await bridge.close();
    await queue.close();
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    storage,
    queue,
    options,
    readResult: (path, caller = context) =>
      tool.invoke(caller, {
        name: 'workspace_read',
        input: { path },
        callId: 'read-result',
        runId: 'parent-run',
      }),
    get bridge() {
      return bridge;
    },
    setResult: (r) => {
      result = r;
    },
    activity: {
      profileId: 'codex',
      conversationId: main.conversationId,
      parentThreadId: 'parent',
      childThreadId: 'child',
      activityId: 'started',
      kind: 'started',
    },
    restart: async () => {
      await bridge.close();
      bridge = createSubagentResults(options);
    },
  };
}
test('a crash after queue admission retries the persisted result with the same idempotency key', async (t) => {
  const f = await fixture(t);
  await f.bridge.close();
  let first = true;
  const bridge = createSubagentResults({
    ...f.options,
    conversations: {
      ...f.queue,
      deliver: async (...args) => {
        const receipt = await f.queue.deliver(...args);
        if (first) {
          first = false;
          throw Error('lost receipt');
        }
        return receipt;
      },
    },
  });
  t.after(() => bridge.close());
  f.setResult({ nativeId: 'one', status: 'completed', text: 'Durable result' });
  await bridge.observe(context, { ...f.activity, kind: 'completed' });
  const pending = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 100 }),
  );
  assert.equal(pending.items[0].value.pending, true);
  await bridge.resume(context);
  assert.equal((await f.queue.snapshot(context)).turns.length, 1);
});

test('persisted receipts are not drained under a different principal or account', async (t) => {
  const f = await fixture(t);
  await f.bridge.observe(context, f.activity);
  f.setResult({ nativeId: 'one', status: 'completed', text: 'private result' });
  await f.bridge.resume({ ...context, principalId: 'other' });
  await f.bridge.resume({ ...context, scope: { ...context.scope, accountId: 'other' } });
  assert.equal((await f.queue.snapshot(context)).turns.length, 0);
  await f.bridge.resume(context);
  assert.equal((await f.queue.snapshot(context)).turns.length, 1);
});

test('a child receipt without a current parent stays untouched when recovery resumes', async (t) => {
  const f = await fixture(t);
  await f.bridge.observe(context, { ...f.activity, conversationId: 'missing-parent' });
  const read = t.mock.method(f.options.runtimes, 'readSubagentResult');
  const errors = t.mock.method(f.options, 'onError');
  const receipts = () =>
    f.storage.transaction(context, (tx) => tx.list('runtime-subagent-results', { limit: 100 }));
  const before = await receipts();
  await f.bridge.resume(context);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(errors.mock.callCount(), 0);
  assert.equal(f.bridge.isIdle(), true);
  assert.deepEqual(await receipts(), before);
});

test('history sidechat receipts read from native history home and keep the owner result partition across delegationRefs', async (t) => {
  const f = await fixture(t);
  await f.bridge.close();
  const root = await mkdtemp(tmpdir() + '/hh-codex-homes-');
  const isolatedHome = join(root, 'isolated-home');
  const nativeHome = join(root, 'native-home');
  const script = join(root, 'fake-codex.mjs');
  await writeFile(
    script,
    `
    import { createInterface } from 'node:readline';
    const home = process.env.CODEX_HOME;
    const nativeHome = ${JSON.stringify(nativeHome)};
    const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
    createInterface({ input: process.stdin }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') return send({ id: msg.id, result: { userAgent: 'codex/0.175.0' } });
      if (msg.method === 'initialized') return;
      if (msg.method === 'thread/read') {
        if (msg.params?.threadId === 'native-child' && home === nativeHome)
          return send({ id: msg.id, result: { thread: { id: 'native-child' } } });
        return send({
          id: msg.id,
          error: { code: -32600, message: 'thread not loaded: ' + msg.params?.threadId },
        });
      }
      if (msg.method === 'thread/turns/list') {
        return send({
          id: msg.id,
          result: {
            data: [
              {
                id: 'turn-native-1',
                status: 'completed',
                items: [{ type: 'agentMessage', text: 'Recovered from native history home' }],
              },
            ],
          },
        });
      }
    });
    `,
  );
  const host = createRuntimeHost({
    bindRuntime: createHarnessRuntime,
    completeInference: runHarnessInference,
    profiles: [
      {
        profileId: 'codex',
        kind: 'codex',
        hostId: 'local',
        historySidechat: true,
        scope: context.scope,
        principalId: context.principalId,
        driver: {
          kind: 'codex',
          historyHome: nativeHome,
          options: {
            command: process.execPath,
            commandArgs: [script],
            cwd: root,
            env: { ...process.env, CODEX_HOME: isolatedHome },
          },
        },
      },
    ],
    tools: { list: async () => [], invoke: async () => ({ callId: 'none', output: {} }) },
    systemPrompt: '',
  });
  const errors = [];
  const bridge = createSubagentResults({
    ...f.options,
    runtimes: host,
    onError: (e) => errors.push(e),
  });
  t.after(async () => {
    await bridge.close();
    await host.close();
    await rm(root, { recursive: true, force: true });
  });

  const sidechat = await f.queue.create(context, {
    title: 'sidechat',
    historyProfileId: 'codex',
    clientConversationId: 'sidechat-draft',
  });
  // Persist without nativeSession flag to also verify recovery of legacy sidechat receipts.
  await bridge.observe(context, {
    profileId: 'codex',
    conversationId: sidechat.conversationId,
    parentThreadId: 'native-parent',
    childThreadId: 'native-child',
    activityId: 'started-1',
    kind: 'started',
  });
  await bridge.resume({ ...context, delegationRef: 'background-poll' });
  assert.deepEqual(errors, []);
  assert.equal(bridge.isIdle(), true);

  const rows = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 100 }),
  );
  assert.equal(rows.items.length, 1);
  assert.equal(rows.items[0].value.pending, false);
  const savedPath = rows.items[0].value.resultPath;
  assert.equal(typeof savedPath, 'string');
  const readBack = await f.readResult(savedPath, context);
  assert.match(JSON.stringify(readBack), /Recovered from native history home/);

  // A child missing from its owning home translates to not_found and retires cleanly.
  await bridge.observe(context, {
    profileId: 'codex',
    conversationId: sidechat.conversationId,
    parentThreadId: 'native-parent',
    childThreadId: 'deleted-child',
    activityId: 'completed-missing',
    kind: 'completed',
  });
  assert.deepEqual(errors, []);
  assert.equal(bridge.isIdle(), true);
  const afterMissing = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 100 }),
  );
  const retired = afterMissing.items.find(
    (item) => item.value.activity.childThreadId === 'deleted-child',
  );
  assert.equal(retired?.value.pending, false);
  assert.equal(retired?.value.suppressed, 'result_unavailable');
});

test('shutdown waits for an observation commit and leaves its delivery to recovery', async (t) => {
  const f = await fixture(t);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const transaction = f.storage.transaction.bind(f.storage);
  t.mock.method(
    f.storage,
    'transaction',
    (ctx, fn) =>
      transaction(ctx, async (tx) => {
        const result = await fn(tx);
        entered.resolve();
        await release.promise;
        return result;
      }),
    { times: 1 },
  );
  const read = t.mock.method(f.options.runtimes, 'readSubagentResult');
  f.setResult({ nativeId: 'saved', status: 'completed', text: 'saved' });
  const observing = f.bridge.observe(context, { ...f.activity, kind: 'completed' });
  await entered.promise;
  const idle = f.bridge.isIdle();
  let closed = false;
  const closing = f.bridge.close().then(() => {
    closed = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  const early = closed;
  release.resolve();
  await Promise.all([closing, observing]);
  assert.equal(idle, false);
  assert.equal(early, false);
  assert.equal(read.mock.callCount(), 0);
  await f.restart();
  await f.bridge.resume(context);
  assert.equal((await f.queue.snapshot(context)).turns.length, 1);
});

test('a rejected observation releases its restart guard', async (t) => {
  const f = await fixture(t);
  t.mock.method(
    f.storage,
    'transaction',
    async () => {
      throw Error('commit failed');
    },
    { times: 1 },
  );
  await assert.rejects(f.bridge.observe(context, f.activity), /commit failed/);
  assert.equal(f.bridge.isIdle(), true);
  await f.bridge.close();
});

test('a second principal cannot reopen a settled child or replace its owner', async (t) => {
  const f = await fixture(t);
  const rows = () =>
    f.storage.transaction(context, (tx) => tx.list('runtime-subagent-results', { limit: 10 }));
  const activity = { ...f.activity, kind: 'completed' };
  f.setResult({ nativeId: 'first', status: 'completed', text: 'first' });
  await f.bridge.observe(context, activity);
  await f.bridge.resume(context);
  const before = await rows();
  assert.equal(before.items[0].value.pending, false);
  f.setResult({ nativeId: 'next', status: 'completed', text: 'next' });
  const next = { ...activity, activityId: 'next' };
  await assert.rejects(f.bridge.observe({ ...context, principalId: 'other' }, next), {
    code: 'forbidden',
  });
  assert.deepEqual(await rows(), before);
  assert.equal(f.bridge.isIdle(), true);
  await f.bridge.observe({ ...context, delegationRef: 'new' }, next);
  assert.equal((await f.queue.snapshot(context)).turns.length, 2);
  assert.deepEqual((await rows()).items[0].value.context, context);
});

test('a late read cannot settle a newer activity in the same thread', async (t) => {
  const f = await fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  t.mock.method(
    f.options.runtimes,
    'readSubagentResult',
    async () => {
      started.resolve();
      return release.promise;
    },
    { times: 1 },
  );
  const work = f.bridge.observe(context, { ...f.activity, kind: 'completed' });
  await started.promise;
  try {
    await f.bridge.observe(context, { ...f.activity, activityId: 'next', kind: 'interacted' });
  } finally {
    release.resolve({ nativeId: 'older', status: 'completed', text: 'older' });
    await work;
  }
  const rows = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 10 }),
  );
  assert.equal(rows.items[0].value.activity.activityId, 'next');
  assert.equal(rows.items[0].value.pending, true);
  assert.equal(rows.items[0].value.result, undefined);
  f.setResult({ nativeId: 'newer', status: 'completed', text: 'newer' });
  await f.bridge.resume(context);
  assert.equal(f.bridge.isIdle(), true);
  const settled = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 10 }),
  );
  assert.equal(settled.items[0].value.lastDeliveredRunId, 'newer');
});

test('an evicted owner rebuilds from storage while a recently used owner stays warm', async (t) => {
  const f = await fixture(t);
  let scans = 0;
  const transaction = f.storage.transaction.bind(f.storage);
  t.mock.method(f.storage, 'transaction', (ctx, fn) =>
    transaction(ctx, (tx) =>
      fn({
        ...tx,
        list: (...args) => {
          if (args[0] === 'runtime-subagent-results') scans++;
          return tx.list(...args);
        },
      }),
    ),
  );
  const resume = (n) => f.bridge.resume({ ...context, principalId: 'owner-' + n });
  for (let i = 0; i < 100; i++) await resume(i);
  assert.equal(scans, 100);
  await resume(99);
  assert.equal(scans, 100);
  await resume(0);
  assert.equal(scans, 101);
  assert.equal(f.bridge.isIdle(), true);
});

test('a bounded set of readers progresses around a blocked child and close waits for it', async (t) => {
  const f = await fixture(t);
  for (let n = 0; n < 12; n++)
    await f.bridge.observe(context, { ...f.activity, childThreadId: 'child-' + n });
  let active = 0,
    peak = 0;
  const seen = new Set();
  const first = Promise.withResolvers();
  const rest = Promise.withResolvers();
  const started = Promise.withResolvers();
  f.options.runtimes.readSubagentResult = async (_, profile, id) => {
    seen.add(id);
    active++;
    peak = Math.max(peak, active);
    if (seen.size === 1) {
      started.resolve();
      await first.promise;
    } else {
      await rest.promise;
    }
    active--;
    return { nativeId: id, status: 'completed', text: 'result for ' + id };
  };
  const work = f.bridge.resume(context);
  try {
    await started.promise;
    await t.waitFor(() => assert.equal(seen.size, 4), { timeout: 5000 });
    rest.resolve();
    await t.waitFor(() => assert.equal(seen.size, 12), { timeout: 10000 });
    // The blocked reader is still holding the first child. Progress means
    // actual queue admission of all its siblings, not merely starting their reads.
    await t.waitFor(async () => assert.equal((await f.queue.snapshot(context)).turns.length, 11), {
      timeout: 10000,
    });
    assert.equal(peak, 4);
    let closed = false;
    const closing = f.bridge.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closed, false);
    first.resolve();
    await closing;
  } finally {
    first.resolve();
    rest.resolve();
    await work;
  }
  assert.equal(active, 0);
});

test('warm recovery reads pending IDs only, notices new work and rebuilds after restart', async (t) => {
  const f = await fixture(t);
  await f.bridge.close();
  const key = 'runtime-subagent-results';
  await f.storage.transaction(context, async (tx) => {
    for (let n = 0; n < 300; n++)
      await tx.put(key, {
        id: 'done-' + n,
        expectedRevision: null,
        value: { context, activity: f.activity, pending: false },
      });
  });
  let scans = 0,
    reads = 0;
  const storage = {
    ...f.storage,
    transaction: (ctx, fn) =>
      f.storage.transaction(ctx, (tx) =>
        fn(
          new Proxy(tx, {
            get(obj, name) {
              if (name === 'list' || name === 'get')
                return async (...args) => {
                  if (args[0] === key) {
                    if (name === 'list') scans++;
                    else reads++;
                  }
                  return obj[name](...args);
                };
              return Reflect.get(obj, name);
            },
          }),
        ),
      ),
  };
  const calls = [];
  const start = () =>
    createSubagentResults({
      ...f.options,
      storage,
      runtimes: {
        readSubagentResult: async (_, profile, id) => {
          calls.push(id);
          return null;
        },
      },
    });
  let bridge = start();
  t.after(() => bridge.close());
  await bridge.observe(context, f.activity);
  await bridge.resume(context);
  assert.equal(scans, 4);
  reads = 0;
  await bridge.resume(context);
  assert.equal(scans, 4);
  assert.equal(reads, 1);
  await bridge.observe(context, { ...f.activity, childThreadId: 'sibling' });
  await bridge.resume(context);
  assert.equal(scans, 4);
  assert.ok(calls.includes('sibling'));
  await bridge.close();
  bridge = start();
  calls.length = 0;
  await bridge.resume(context);
  assert.equal(scans, 8);
  assert.deepEqual(calls.sort(), ['child', 'sibling']);
});

test('transient recovery errors back off after one immediate retry and do not multiply across delegationRefs', async (t) => {
  const f = await fixture(t);
  await f.bridge.close();
  let calls = 0;
  const errors = [];
  const bridge = createSubagentResults({
    ...f.options,
    runtimes: {
      readSubagentResult: async () => {
        calls++;
        throw new ApplicationError('unavailable', 'runtime disconnected');
      },
    },
    onError: (e) => errors.push(e),
  });
  t.after(() => bridge.close());

  await bridge.observe(context, { ...f.activity, kind: 'completed' });
  assert.equal(calls, 1);
  // First explicit resume retries immediately (e.g. crash recovery).
  await bridge.resume({ ...context, delegationRef: 'poll-1' });
  assert.equal(calls, 2);
  // Subsequent polls with different delegationRefs within the backoff window do not re-invoke RPC.
  await bridge.resume({ ...context, delegationRef: 'poll-2' });
  await bridge.resume({ ...context, delegationRef: 'poll-3' });
  assert.equal(calls, 2);
  assert.equal(errors.length, 2);
});

const completed = (f, id) => ({ ...f.activity, kind: 'completed', activityId: id });
const childAnswer = (id) => ({ nativeId: id, status: 'completed', text: 'Evidence ' + id });

async function recoverChild(f) {
  await f.restart();
  await f.bridge.resume(context);
}

for (const [name, reuseId] of [
  ['a newer completion during an earlier native read survives recovery', false],
  ['a late read cannot retire a second turn when OpenCode reuses a completion ID', true],
]) {
  test(name, async (t) => {
    const f = await fixture(t);
    const read = Promise.withResolvers();
    const started = Promise.withResolvers();
    const deliver = t.mock.method(f.queue, 'deliver');
    t.mock.method(
      f.options.runtimes,
      'readSubagentResult',
      async () => {
        started.resolve();
        return read.promise;
      },
      { times: 1 },
    );
    // OpenCode identifies a status notification by parent, child and status, not turn.
    const terminal = (id) =>
      reuseId
        ? {
            ...completed(f, JSON.stringify(['parent', 'child', 'completed'])),
            profileId: 'opencode',
          }
        : completed(f, id);
    const first = f.bridge.observe(context, terminal('activity-1'));
    await started.promise;
    await f.bridge.observe(
      context,
      reuseId
        ? {
            ...f.activity,
            profileId: 'opencode',
            kind: 'started',
            activityId: JSON.stringify(['parent', 'child', 'running']),
          }
        : { ...f.activity, kind: 'interacted', activityId: 'follow-up' },
    );
    f.setResult(childAnswer('two'));
    const next = terminal('activity-2');
    const second = f.bridge.observe(context, next);
    try {
      // observe persists before joining the in-flight drain. Wait for that write.
      await t.waitFor(async () => {
        const rows = await f.storage.transaction(context, (tx) =>
          tx.list('runtime-subagent-results', { limit: 1 }),
        );
        assert.equal(rows.items[0].value.activity.activityId, next.activityId);
      });
    } finally {
      read.resolve(childAnswer('one'));
      await Promise.all([first, second]);
    }
    await recoverChild(f);
    assert.deepEqual(
      deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
      ['subagent:child:one', 'subagent:child:two'],
    );
    assert.equal((await f.queue.snapshot(context)).turns.length, 2);
    assert.equal(f.bridge.isIdle(), true);
  });
}

for (const profileId of ['codex', 'opencode']) {
  test(`${profileId}: a parent change during a latest read cannot suppress the follow-up`, async (t) => {
    const f = await fixture(t);
    const deliver = t.mock.method(f.queue, 'deliver');
    const getRun = t.mock.method(f.queue, 'getRun', async (_, id) => ({
      state: id === 'old' ? 'cancelled' : 'running',
    }));
    const started = { ...f.activity, profileId, parentRunId: 'old' };
    await f.bridge.observe(context, started);
    const latest = childAnswer('follow-up');
    f.setResult(latest);
    t.mock.method(
      f.options.runtimes,
      'readSubagentResult',
      async () => {
        // OpenCode can repeat the same running notification across parent turns.
        await f.bridge.observe(context, {
          ...started,
          ...(profileId === 'codex' ? { kind: 'interacted', activityId: 'next' } : {}),
          parentRunId: 'new',
        });
        return latest;
      },
      { times: 1 },
    );
    await f.bridge.resume(context);
    const [row] = await f.storage.transaction(
      context,
      async (tx) => (await tx.list('runtime-subagent-results', { limit: 1 })).items,
    );
    assert.equal(row.value.activity.parentRunId, 'new');
    assert.equal(row.value.pending, true);
    assert.equal(row.value.capturedTurn, undefined);
    assert.equal(getRun.mock.callCount(), 0);

    await recoverChild(f);
    await f.bridge.observe(context, { ...completed(f, 'done'), profileId });
    assert.deepEqual(
      getRun.mock.calls.map((call) => call.arguments[1]),
      ['new'],
    );
    assert.equal(deliver.mock.callCount(), 1);
    assert.equal(deliver.mock.calls[0].arguments[1].sourceRef, 'subagent:child:follow-up');
    assert.equal((await f.queue.snapshot(context)).turns.length, 1);
    assert.equal(f.bridge.isIdle(), true);
  });
}

test('a newer completion cannot evict an older persisted result awaiting admission', async (t) => {
  const f = await fixture(t);
  const original = f.queue.deliver.bind(f.queue);
  const delivered = [];
  t.mock.method(f.queue, 'getRun', async () => ({ state: 'running' }));
  let unavailable = true;
  t.mock.method(f.queue, 'deliver', async (ctx, input) => {
    if (unavailable) throw new Error('queue offline');
    const receipt = await original(ctx, input);
    delivered.push([input.sourceRef, input.parentRunId]);
    return receipt;
  });
  f.setResult(childAnswer('one'));
  await f.bridge.observe(context, { ...completed(f, 'activity-1'), parentRunId: 'parent-1' });
  await f.restart();
  f.setResult(childAnswer('two'));
  unavailable = false;
  await f.bridge.observe(context, { ...completed(f, 'activity-2'), parentRunId: 'parent-2' });
  await recoverChild(f);
  assert.deepEqual(delivered, [
    ['subagent:child:one', 'parent-1'],
    ['subagent:child:two', 'parent-2'],
  ]);
  assert.equal((await f.queue.snapshot(context)).turns.length, 2);
  assert.equal(f.bridge.isIdle(), true);
});

test('a lost acknowledgement and a new activity retry one key without losing the follow-up', async (t) => {
  const f = await fixture(t);
  const original = f.queue.deliver.bind(f.queue);
  const attempts = [];
  t.mock.method(f.queue, 'deliver', async (ctx, input) => {
    attempts.push(input);
    const receipt = await original(ctx, input);
    if (attempts.length === 1) throw new Error('lost acknowledgement');
    return receipt;
  });
  f.setResult(childAnswer('one'));
  await f.bridge.observe(context, { ...completed(f, 'activity-1'), userRequested: true });
  await f.bridge.observe(context, {
    ...f.activity,
    kind: 'interacted',
    activityId: 'follow-up',
    userRequested: false,
  });
  f.setResult(childAnswer('two'));
  await f.bridge.observe(context, completed(f, 'activity-2'));
  await recoverChild(f);
  assert.deepEqual(
    attempts.map((a) => a.sourceRef),
    ['subagent:child:one', 'subagent:child:one', 'subagent:child:two'],
  );
  assert.deepEqual(attempts[0], attempts[1]);
  assert.notEqual(attempts[0].clientMessageId, attempts[2].clientMessageId);
  assert.equal((await f.queue.snapshot(context)).turns.length, 2);
  assert.equal(f.bridge.isIdle(), true);
});

test('an unavailable sibling does not swallow another child; recheck cancellation on recovery', async (t) => {
  const f = await fixture(t);
  let cancelled = false;
  t.mock.method(f.queue, 'getRun', async () => ({ state: cancelled ? 'cancelled' : 'running' }));
  const real = f.queue.deliver.bind(f.queue);
  const delivered = [];
  t.mock.method(f.queue, 'deliver', async (ctx, input) => {
    if (input.sourceRef.includes(':blocked:')) throw Error('offline');
    delivered.push(input.sourceRef);
    return real(ctx, input);
  });
  f.options.runtimes.readSubagentResult = async (_ctx, _profile, id) => childAnswer(id + '-result');
  await f.bridge.observe(context, {
    ...completed(f, 'first'),
    childThreadId: 'blocked',
    parentRunId: 'parent-cancel',
  });
  await f.bridge.observe(context, { ...completed(f, 'second'), childThreadId: 'healthy' });
  assert.deepEqual(delivered, ['subagent:healthy:healthy-result']);
  assert.equal(f.bridge.isIdle(), false);
  cancelled = true;
  await f.restart();
  await f.bridge.resume(context);
  assert.equal(f.bridge.isIdle(), true);
  assert.equal((await f.queue.snapshot(context)).turns.length, 1);
  const retired = await f.storage.transaction(context, (tx) =>
    tx.list('runtime-subagent-results', { limit: 20 }),
  );
  assert.equal(
    retired.items.find((i) => i.value.activity.childThreadId === 'blocked').value.suppressed,
    'parent_cancelled',
  );
});

test('a paused Goal accumulates multiple results and replays them in order after restart', async (t) => {
  const f = await fixture(t);
  const parent = await f.queue.main(context);
  t.mock.method(f.queue, 'get', async () => ({
    ...parent,
    goalId: 'goal-for-probe',
    purpose: 'goal',
  }));
  let state = 'paused';
  t.mock.method(f.storage.goals, 'get', async () => ({ state }));
  const deliver = t.mock.method(f.queue, 'deliver');
  for (const n of [1, 2, 3]) {
    f.setResult(childAnswer(String(n)));
    await f.bridge.observe(context, completed(f, 'activity-' + n));
  }
  assert.equal(deliver.mock.calls.length, 0);
  await f.restart();
  state = 'active';
  await f.bridge.resume(context);
  assert.deepEqual(
    deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
    ['subagent:child:1', 'subagent:child:2', 'subagent:child:3'],
  );
  assert.equal((await f.queue.snapshot(context)).turns.length, 3);
});

test('a pending legacy receipt survives the first new activity after upgrade', async (t) => {
  const f = await fixture(t);
  await f.bridge.observe(context, f.activity);
  await f.storage.transaction(context, async (tx) => {
    const [row] = (await tx.list('runtime-subagent-results', { limit: 1 })).items;
    await tx.put('runtime-subagent-results', {
      id: row.id,
      expectedRevision: row.revision,
      value: {
        ...row.value,
        result: childAnswer('legacy'),
        resultPath: join(f.options.directory, 'old.md'),
      },
    });
  });
  const deliver = t.mock.method(f.queue, 'deliver');
  f.setResult(childAnswer('new'));
  await f.bridge.observe(context, completed(f, 'after-upgrade'));
  assert.deepEqual(
    deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
    ['subagent:child:legacy', 'subagent:child:new'],
  );
  assert.equal(await readFile(join(f.options.directory, 'old.md'), 'utf8'), 'Evidence legacy');
});

test('a queue outage across a page boundary preserves every result in capture order', async (t) => {
  const f = await fixture(t);
  const original = f.queue.deliver.bind(f.queue);
  const refs = [];
  let offline = true;
  t.mock.method(f.queue, 'deliver', async (ctx, input) => {
    if (offline) throw Error('offline');
    const receipt = await original(ctx, input);
    refs.push(input.sourceRef);
    return receipt;
  });
  const ids = Array.from({ length: 101 }, (_, i) => String(101 - i));
  for (const id of ids) {
    f.setResult(childAnswer(id));
    await f.bridge.observe(context, completed(f, 'activity-' + id));
  }
  offline = false;
  await recoverChild(f);
  assert.deepEqual(
    refs,
    ids.map((id) => 'subagent:child:' + id),
  );
  assert.equal((await f.queue.snapshot(context)).turns.length, ids.length);
  assert.equal(f.bridge.isIdle(), true);
});

test('native catch-up must prove the whole range before advancing a child checkpoint', async (t) => {
  const f = await fixture(t);
  const seen = [];
  const deliver = t.mock.method(f.queue, 'deliver');
  f.options.runtimes.readSubagentResultsSince = async (_ctx, _profile, _child, anchor) => {
    seen.push(anchor);
    if (seen.length === 1) return [childAnswer('two')];
    return [childAnswer('two'), childAnswer('three')];
  };
  f.setResult(childAnswer('one'));
  await f.bridge.observe(context, completed(f, 'first'));
  f.setResult(childAnswer('three'));
  await f.bridge.observe(context, completed(f, 'last'));
  assert.equal(f.bridge.isIdle(), false);
  assert.equal(deliver.mock.callCount(), 1);
  await recoverChild(f);
  assert.deepEqual(seen, ['one', 'one']);
  assert.deepEqual(
    deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
    ['subagent:child:one', 'subagent:child:two', 'subagent:child:three'],
  );
  assert.equal(f.bridge.isIdle(), true);
});

test('recovery admits committed receipts before waiting for unrelated history', async (t) => {
  const f = await fixture(t);
  const gate = Promise.withResolvers();
  const reading = Promise.withResolvers();
  const original = f.queue.deliver.bind(f.queue);
  const attempts = [];
  t.mock.method(f.queue, 'deliver', async (ctx, input) => {
    attempts.push(input.sourceRef);
    if (attempts.length === 1) throw Error('offline');
    return original(ctx, input);
  });
  f.setResult(childAnswer('saved'));
  await f.bridge.observe(context, completed(f, 'first'));
  await f.bridge.observe(context, { ...f.activity, childThreadId: 'slow' });
  await f.restart();
  f.options.runtimes.readSubagentResult = async () => {
    reading.resolve();
    return gate.promise;
  };
  const work = f.bridge.resume(context);
  try {
    await reading.promise;
    assert.equal((await f.queue.snapshot(context)).turns.length, 1);
    assert.deepEqual(attempts, ['subagent:child:saved', 'subagent:child:saved']);
  } finally {
    gate.resolve(childAnswer('next'));
    await work;
  }
  assert.equal((await f.queue.snapshot(context)).turns.length, 2);
  assert.equal(f.bridge.isIdle(), true);
});

test('new notifications for one native idle record do not enqueue it again', async (t) => {
  const f = await fixture(t);
  f.setResult(childAnswer('one'));
  await f.bridge.observe(context, completed(f, 'first'));
  await f.restart();
  await f.bridge.observe(context, completed(f, 'again'));
  assert.equal((await f.queue.snapshot(context)).turns.length, 1);
  f.setResult(childAnswer('two'));
  await f.bridge.observe(context, completed(f, 'next'));
  assert.equal((await f.queue.snapshot(context)).turns.length, 2);
});

test('a latest-only driver behind a range-capable host delivers subsequent completions', async (t) => {
  const f = await fixture(t);
  const deliver = t.mock.method(f.queue, 'deliver');
  const anchors = [];
  f.options.runtimes.readSubagentResultsSince = async (_ctx, _profile, _child, anchor) => {
    anchors.push(anchor);
    return undefined;
  };
  for (const id of ['one', 'two', 'three']) {
    f.setResult(childAnswer(id));
    await f.bridge.observe(context, completed(f, id));
    await recoverChild(f);
  }
  assert.deepEqual(anchors, ['one', 'two']);
  assert.deepEqual(
    deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
    ['subagent:child:one', 'subagent:child:two', 'subagent:child:three'],
  );
  assert.equal(f.bridge.isIdle(), true);
});

test('only a stable gap at the observed tip permits a fresh child checkpoint', async (t) => {
  const f = await fixture(t);
  t.mock.method(f.queue, 'getRun', async () => ({ state: 'running' }));
  const errors = t.mock.method(f.options, 'onError');
  const deliver = t.mock.method(f.queue, 'deliver');
  const anchors = [];
  f.options.runtimes.readSubagentResultsSince = async (_ctx, _profile, _child, anchor) => {
    anchors.push(anchor);
    if (anchors.length === 1) return null;
    if (anchors.length === 2) return { status: 'gap', latestNativeId: 'other' };
    if (anchors.length === 3) return { status: 'gap', latestNativeId: 'three' };
    return [childAnswer('four'), childAnswer('five')];
  };
  const observe = async (id) => {
    f.setResult(childAnswer(id));
    await f.bridge.observe(context, { ...completed(f, id), parentRunId: 'same-parent' });
  };
  await observe('one');
  await observe('three');
  await recoverChild(f);
  assert.equal(deliver.mock.callCount(), 1);
  assert.equal(f.bridge.isIdle(), false);
  await recoverChild(f);
  assert.equal(deliver.mock.callCount(), 2);
  assert.match(errors.mock.calls.at(-1).arguments[0].message, /history gap/);
  await observe('five');
  await recoverChild(f);
  assert.deepEqual(anchors, ['one', 'one', 'one', 'three']);
  assert.deepEqual(
    deliver.mock.calls.map((c) => c.arguments[1].sourceRef),
    ['subagent:child:one', 'subagent:child:three', 'subagent:child:four', 'subagent:child:five'],
  );
  assert.equal(f.bridge.isIdle(), true);
});
