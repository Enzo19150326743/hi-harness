import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
