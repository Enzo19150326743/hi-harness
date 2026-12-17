import { testDirectory } from '../support/test-directory.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createGoalToolService } from '../../packages/tools/dist/index.js';
import { createIssuedMemoryEvidence } from '../../apps/runtime-service/dist/bootstrap/memory/memory-read.js';

const goalInput = {
  ownerPrincipalId: 'synthetic-user',
  homeConversationId: 'synthetic-chat',
  title: 'Release',
  description: 'Track the release',
  kind: 'outcome',
  rules: ['a', 'b', 'c', 'd'],
  doneWhen: ['Production is live'],
};
async function fixture(t) {
  const root = await testDirectory('hh-goal-work-');
  const storage = await openSqliteStorage({ dataRoot: root });
  t.after(() => storage.close());
  return { root, storage };
}

test('Dependency edits reject transitive cycles and invalid links; reopening blocks again', async (t) => {
  const { storage } = await fixture(t);
  const goal = await storage.goals.create(testScope, goalInput);
  const otherGoal = await storage.goals.create(testScope, goalInput);
  const create = async (dependsOn = []) =>
    (
      await storage.tasks.create(testScope, {
        owner: { goalId: goal.goalId },
        title: 'T',
        description: 'D',
        dependsOn,
      })
    ).task;
  const edit = async (task, patch) =>
    storage.tasks.update(testScope, {
      taskId: task.taskId,
      expectedRevision: (await storage.tasks.get(testScope, task.taskId)).revision,
      patch,
    });
  const a = await create();
  const b = await create([a.taskId]);
  const c = await create([b.taskId]);
  const { task: foreign } = await storage.tasks.create(testScope, {
    owner: { goalId: otherGoal.goalId },
    title: 'F',
    description: 'D',
  });
  for (const dependsOn of [[c.taskId], [foreign.taskId], ['missing'], [b.taskId, b.taskId]])
    assert.deepEqual(await edit(a, { dependsOn }), { status: 'invalid_dependency' }, dependsOn);
  assert.deepEqual((await storage.tasks.get(testScope, a.taskId)).dependsOn, []);
  await edit(a, { state: 'done' });
  assert.deepEqual((await storage.tasks.get(testScope, b.taskId)).blockedBy, []);
  await edit(a, { state: 'open' });
  assert.deepEqual((await storage.tasks.get(testScope, b.taskId)).blockedBy, [a.taskId]);
  const listed = await storage.tasks.list(testScope, goal.goalId, { limit: 20 });
  assert.deepEqual(listed.items.find((task) => task.taskId === b.taskId).blockedBy, [a.taskId]);
  const cleared = await edit(b, { dependsOn: [] });
  assert.deepEqual([cleared.task.dependsOn, cleared.task.blockedBy], [[], []]);
});

test('Progress is durable, scoped and deduplicated across connections; paging loses no records', async (t) => {
  const { root, storage } = await fixture(t);
  const other = await openSqliteStorage({ dataRoot: root });
  t.after(() => other.close());
  const goal = await storage.goals.create(testScope, goalInput);
  const input = {
    subject: { type: 'goal', id: goal.goalId },
    operationId: 'op-1',
    summary: 'Found blocker',
    content: 'Missing config',
    actor: { type: 'agent', id: 'synthetic-agent' },
    runId: 'synthetic-run',
    evidenceRefs: ['artifact:report'],
  };
  const results = await Promise.all([
    storage.goalProgress.append(testScope, input),
    other.goalProgress.append(testScope, input),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['created', 'duplicate']);
  assert.equal(results[0].progress.progressId, results[1].progress.progressId);
  assert.deepEqual(
    await storage.goalProgress.append(
      { tenantId: 'default', accountId: 'other', agentId: 'default' },
      input,
    ),
    {
      status: 'not_found',
    },
  );
  await storage.goalProgress.append(testScope, {
    published: true,
    ...input,
    operationId: 'op-2',
    summary: 'Follow-up',
  });
  await storage.goalProgress.append(testScope, {
    published: true,
    ...input,
    operationId: 'op-3',
    summary: 'Resolved',
  });
  const page1 = await storage.goalProgress.list(
    testScope,
    { type: 'goal', id: goal.goalId },
    { limit: 2 },
  );
  const page2 = await storage.goalProgress.list(
    testScope,
    { type: 'goal', id: goal.goalId },
    {
      limit: 2,
      cursor: page1.nextCursor,
    },
  );
  assert.equal(new Set([...page1.items, ...page2.items].map((u) => u.progressId)).size, 3);
  assert.equal(page2.nextCursor, undefined);
  assert.deepEqual(
    (
      await storage.goalProgress.list(
        { tenantId: 'default', accountId: 'other', agentId: 'default' },
        { type: 'goal', id: goal.goalId },
        { limit: 20 },
      )
    ).items,
    [],
  );
  assert.deepEqual(await storage.goals.get(testScope, goal.goalId), goal);
  await storage.close();
  await other.close();
  const reopened = await openSqliteStorage({ dataRoot: root });
  t.after(() => reopened.close());
  assert.equal(
    (await reopened.goalProgress.list(testScope, { type: 'goal', id: goal.goalId }, { limit: 20 }))
      .items.length,
    3,
  );
});

const testScope = { tenantId: 'default', accountId: 'default', agentId: 'default' };

test('a progress retry across runs reuses the original publication before media and quota', async (t) => {
  const { storage, root } = await fixture(t);
  const goal = await storage.goals.create(testScope, goalInput);
  const context = {
    scope: testScope,
    principalId: goalInput.ownerPrincipalId,
    requestId: 'request',
    traceId: 'trace',
  };
  let resolved = 0;
  const invoke = (db, runId, patch = {}, conversationId = 'main') =>
    createGoalToolService(db, {
      resolveProgressMedia: async () => {
        resolved++;
        return {};
      },
    }).invoke(context, {
      name: 'goals_publish_progress',
      runId,
      callId: 'call-' + runId,
      origin: conversationId ? { conversationId, runId } : undefined,
      input: {
        goalId: goal.goalId,
        retryKey: 'release/approval',
        summary: 'Package verified',
        kind: 'update',
        attachments: [{ path: 'release.md' }],
        ...patch,
      },
    });
  const first = await invoke(storage, 'first');
  assert.equal(first.output.status, 'created');
  await storage.close();
  const db = await openSqliteStorage({ dataRoot: root });
  t.after(() => db.close());
  const replay = await invoke(db, 'next');
  assert.equal(replay.output.status, 'duplicate');
  assert.equal(replay.output.progress.progressId, first.output.progress.progressId);
  assert.equal(replay.output.progress.runId, 'first');
  assert.equal((await invoke(db, 'changed', { summary: 'Different' })).output.error, 'conflict');
  assert.equal(
    (await invoke(db, 'changed', { attachments: [{ path: 'other.md' }] })).output.error,
    'conflict',
  );
  assert.equal(
    (await invoke(db, 'invalid', { dedupeEvidence: ['1', '2'] })).output.error,
    'invalid_input',
  );
  assert.equal((await invoke(db, 'missing', {}, null)).output.error, 'managed_run_required');
  assert.equal(resolved, 1);
  assert.equal((await invoke(db, 'other', {}, 'other')).output.status, 'created');
  assert.equal((await invoke(db, 'full')).output.status, 'duplicate');
  assert.equal(resolved, 2);
  assert.equal(
    (await db.goalProgress.list(testScope, { type: 'goal', id: goal.goalId }, { limit: 20 })).items
      .length,
    2,
  );
});

test('Memory insight evidence deduplicates across triggers and storage reopen within the owning Goal', async (t) => {
  const { root, storage } = await fixture(t);
  const goal = await storage.goals.create(testScope, goalInput);
  const sibling = await storage.goals.create(testScope, goalInput);
  const goalConversationId = 'goal-conversation';
  const siblingConversationId = 'sibling-conversation';
  const context = { scope: testScope, principalId: goalInput.ownerPrincipalId };
  const initial = {
    goalId: goal.goalId,
    summary: 'Launch threshold changed ahead of review',
    content: 'Confirm the exception and rollback ownership before approval.',
    evidenceRefs: ['https://example.com/retrospective', 'https://example.com/current-review'],
    dedupeEvidence: ['source:review', 'generated:retro'],
  };
  // Keys memory_search_local handed to this Goal in each run that searched; the sibling Goal
  // received none, and the stale run did not search again.
  const issued = new Set(['source:review', 'source:review-revised', 'generated:retro']);
  const invoke = (handle, runId, conversationId, input = initial, caller = context) =>
    createGoalToolService(handle, {
      issuedEvidence: async (_request, goalId, runId, keys) =>
        goalId === goal.goalId && runId !== 'stale-run' && keys.every((key) => issued.has(key)),
      async taskOwner(_request, origin) {
        if (origin.conversationId === goalConversationId) return { goalId: goal.goalId };
        if (origin.conversationId === siblingConversationId) return { goalId: sibling.goalId };
        return { conversationId: origin.conversationId };
      },
    }).invoke(caller, {
      name: 'goals_publish_progress',
      runId,
      callId: 'progress',
      input,
      ...(conversationId && { origin: { runId, conversationId, goalSession: true } }),
    });

  assert.equal((await invoke(storage, 'unmanaged', null)).output.error, 'managed_run_required');
  assert.equal(
    (await invoke(storage, 'cross-goal', siblingConversationId)).output.error,
    'not_found',
  );
  assert.equal(
    (
      await invoke(storage, 'other-owner', goalConversationId, initial, {
        ...context,
        principalId: 'other',
      })
    ).output.error,
    'not_found',
  );
  assert.equal(
    (await invoke(storage, 'force', goalConversationId, { ...initial, force: true })).output.error,
    'invalid_input',
  );
  assert.equal(
    (await invoke(storage, 'no-links', goalConversationId, { ...initial, evidenceRefs: [] })).output
      .error,
    'invalid_input',
  );
  assert.equal(
    (
      await invoke(storage, 'duplicate-ids', goalConversationId, {
        ...initial,
        dedupeEvidence: ['review', ' review '],
      })
    ).output.error,
    'invalid_input',
  );
  assert.equal(
    (
      await invoke(storage, 'invented-ids', goalConversationId, {
        ...initial,
        dedupeEvidence: ['source:review', 'retro-doc'],
      })
    ).output.error,
    'evidence_not_issued',
  );
  assert.equal(
    (await invoke(storage, 'stale-run', goalConversationId)).output.error,
    'evidence_not_issued',
  );
  const first = await invoke(storage, 'event-run', goalConversationId);
  assert.equal(first.output.status, 'created');
  await storage.close();
  const reopened = await openSqliteStorage({ dataRoot: root });
  t.after(() => reopened.close());
  const replay = await invoke(reopened, 'schedule-run', goalConversationId, {
    ...initial,
    summary: 'Same evidence, different wording',
    dedupeEvidence: [...initial.dedupeEvidence].reverse(),
  });
  assert.equal(replay.output.status, 'duplicate');
  assert.equal(replay.output.progress.progressId, first.output.progress.progressId);
  const changed = await invoke(reopened, 'event-revised', goalConversationId, {
    ...initial,
    dedupeEvidence: ['source:review-revised', 'generated:retro'],
  });
  assert.equal(changed.output.status, 'created');
  assert.equal(
    (await reopened.goalProgress.feed(testScope, context.principalId, { limit: 10 })).items.length,
    2,
  );
  await reopened.goals.update(testScope, {
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    patch: { state: 'paused' },
  });
  assert.equal(
    (await invoke(reopened, 'paused', goalConversationId)).output.error,
    'invalid_transition',
  );
});

test('Goal progress takes one search’s keys at their recalled revision; a re-search after an update dedupes', async (t) => {
  const { storage } = await fixture(t);
  const goal = await storage.goals.create(testScope, goalInput);
  const context = { scope: testScope, principalId: goalInput.ownerPrincipalId };
  const runId = 'history-run';
  const source = 'source:verified';
  const memoryId = 'generated:history';
  let revision = 1;
  const evidence = createIssuedMemoryEvidence(() => ({
    generated: { get: async () => ({ revision }) },
  }));
  // What memory_search_local issues for the verified source and its current generated candidate.
  const search = () =>
    evidence.issue(context, goal.goalId, runId, {
      sourceKey: source,
      history: new Map([[memoryId, revision]]),
    });
  evidence.issue(context, goal.goalId, runId, {
    sourceKey: source,
    history: new Map([
      ['h-a', undefined],
      ['h-b', undefined],
    ]),
  });
  search();
  const tool = createGoalToolService(storage, {
    taskOwner: async () => ({ goalId: goal.goalId }),
    issuedEvidence: evidence.has,
  });
  let call = 0;
  const publish = async (keys) =>
    (
      await tool.invoke(context, {
        name: 'goals_publish_progress',
        callId: 'publish-' + ++call,
        runId,
        origin: { conversationId: 'goal', runId, goalSession: true },
        input: {
          goalId: goal.goalId,
          summary: 'Rollout evidence changed',
          content: 'Check the decision against the verified earlier release.',
          evidenceRefs: ['https://example.invalid/current', 'https://example.invalid/history'],
          dedupeEvidence: keys,
        },
      })
    ).output;

  assert.equal((await publish(['h-a', 'h-b'])).error, 'evidence_not_issued');
  assert.equal((await publish([source, 'h-a', memoryId])).error, 'evidence_not_issued');
  assert.equal((await publish([memoryId, source])).status, 'created');
  // Updated after the search: publishing waits for a search that saw the update, which then
  // matches the insight already delivered instead of alerting again.
  revision = 2;
  assert.equal((await publish([source, memoryId])).error, 'evidence_not_issued');
  search();
  assert.equal((await publish([source, memoryId])).status, 'duplicate');
  assert.equal((await publish([source, 'h-a', 'h-b'])).status, 'created');
  const feed = await storage.goalProgress.list(
    testScope,
    { type: 'goal', id: goal.goalId },
    { limit: 20 },
  );
  assert.equal(feed.items.length, 2);
});
