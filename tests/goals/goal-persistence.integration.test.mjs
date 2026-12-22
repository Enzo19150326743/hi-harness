import { createGoalToolService } from '../../packages/tools/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const scope = { tenantId: 'default', accountId: 'workspace-a', agentId: 'default' };
const otherScope = { tenantId: 'default', accountId: 'workspace-b', agentId: 'default' };
const input = {
  ownerPrincipalId: 'test-user',
  title: 'Release check',
  description: 'Verify the release',
  kind: 'outcome',
  homeConversationId: 'test-conversation',
  doneWhen: ['Release is live'],
  rules: ['Read only'],
};
async function fixture(t) {
  const root = await testDirectory('hh-goals-');

  return root;
}
function edit(goal, changes = {}) {
  const patch = { ...changes };
  for (const field of ['doneWhen', 'rules']) {
    if (Array.isArray(patch[field]))
      patch[field] = { replace: patch[field].map((text, index) => ({ number: index + 1, text })) };
  }
  if (!Object.keys(patch).length) patch.title = goal.title;
  return { goalId: goal.goalId, expectedRevision: goal.revision, patch };
}

test('Goal and its unique session survive reopen and remain workspace scoped', async (t) => {
  const dataRoot = await fixture(t);
  const first = await openSqliteStorage({ dataRoot });
  t.after(() => first.close());
  const goal = await first.goals.create(scope, input);
  assert.equal(goal.scope.tenantId, 'default');
  assert.equal(goal.state, 'active');
  assert.equal(goal.revision, 1);
  assert.equal(goal.generation, 1);
  assert.equal(goal.ownerPrincipalId, input.ownerPrincipalId);
  const session = await first.goals.getSession(scope, goal.goalId);
  assert.deepEqual(session, {
    goalId: goal.goalId,
    goalSessionId: goal.goalSessionId,
    planVersion: 0,
    checkpointVersion: 0,
    pendingEventIds: [],
    state: 'idle',
  });
  assert.equal(await first.goals.get(otherScope, goal.goalId), null);
  assert.equal(await first.goals.getSession(otherScope, goal.goalId), null);
  assert.deepEqual(await first.goals.update(otherScope, edit(goal)), { status: 'not_found' });
  await first.close();
  const reopened = await openSqliteStorage({ dataRoot });
  t.after(() => reopened.close());
  assert.deepEqual(await reopened.goals.get(scope, goal.goalId), goal);
  assert.deepEqual(await reopened.goals.getSession(scope, goal.goalId), session);
});

test('stale updates cannot overwrite edits; only semantic edits advance generation', async (t) => {
  const dataRoot = await fixture(t);
  const first = await openSqliteStorage({ dataRoot });
  const second = await openSqliteStorage({ dataRoot });
  t.after(async () => {
    await first.close();
    await second.close();
  });
  const original = await first.goals.create(scope, input);
  const stale = await second.goals.get(scope, original.goalId);
  const renamed = await first.goals.update(scope, edit(original, { title: 'New title' }));
  assert.equal(renamed.status, 'updated');
  assert.equal(renamed.goal.revision, 2);
  assert.equal(renamed.goal.generation, 1);
  assert.deepEqual(
    await second.goals.update(scope, edit(stale, { description: 'Old description' })),
    {
      status: 'conflict',
    },
  );
  const revised = await second.goals.update(
    scope,
    edit(renamed.goal, { doneWhen: ['Production is live'] }),
  );
  assert.equal(revised.status, 'updated');
  assert.equal(revised.goal.generation, 2);
  assert.equal(revised.goal.revision, 3);
  assert.equal(revised.goal.goalSessionId, original.goalSessionId);
  assert.equal(revised.goal.createdAt, original.createdAt);
  assert.deepEqual(await first.goals.get(scope, original.goalId), revised.goal);
});

test('an agent can finish only with settled work and a current update in the same Goal', async (t) => {
  const dataRoot = await fixture(t);
  let db = await openSqliteStorage({ dataRoot });
  t.after(() => db.close());
  const goal = await db.goals.create(scope, input);
  const other = await db.goals.create(scope, input);
  const context = { scope, principalId: input.ownerPrincipalId, traceId: 't', requestId: 'r' };
  let changes = 0,
    sequence = 0;
  const tools = () =>
    createGoalToolService(db, {
      onGoalChanged: async () => {
        changes++;
      },
    });
  const invoke = (name, args) =>
    tools().invoke(context, {
      name,
      runId: 'run',
      callId: String(++sequence),
      input: args,
      origin: { conversationId: goal.goalSessionId, runId: 'run' },
    });
  const finish = (patch = {}) => invoke('goals_edit', edit(goal, { state: 'achieved', ...patch }));
  const publish = async (goalId, kind = 'update') => {
    const result = await invoke('goals_publish_progress', {
      goalId,
      kind,
      summary: 'Release report',
      force: true,
    });
    assert.equal(result.isError, false, JSON.stringify(result.output));
  };
  const rejected = async (patch) => {
    const result = await finish(patch);
    assert.equal(result.output.error, 'invalid_transition', JSON.stringify(result.output));
    assert.deepEqual(await db.goals.get(scope, goal.goalId), goal);
    assert.equal(changes, 0);
  };
  await rejected();
  await publish(other.goalId);
  await rejected();
  await publish(goal.goalId, 'risk');
  await rejected();
  const { task } = await db.tasks.create(scope, {
    owner: { goalId: goal.goalId },
    title: 'Ship',
    description: 'Release',
    worker: 'human',
  });
  await publish(goal.goalId);
  await rejected();
  await db.tasks.update(scope, {
    taskId: task.taskId,
    expectedRevision: task.revision,
    patch: { state: 'in_progress' },
  });
  await rejected();
  const updated = await db.tasks.get(scope, task.taskId);
  await db.tasks.update(scope, {
    taskId: task.taskId,
    expectedRevision: updated.revision,
    patch: { state: 'done' },
  });
  await publish(goal.goalId);
  await rejected({ description: 'Move the finish line' });
  await db.close();
  db = await openSqliteStorage({ dataRoot });
  assert.equal((await finish()).isError, false);
  assert.equal((await db.goals.get(scope, goal.goalId)).state, 'achieved');
  assert.equal(changes, 1);
});

test('confirmation cannot be bypassed by reporting success and cancellation still works', async (t) => {
  const db = await openSqliteStorage({ dataRoot: await fixture(t) });
  t.after(() => db.close());
  const goal = await db.goals.create(scope, input);
  const { task } = await db.tasks.create(scope, {
    owner: { goalId: goal.goalId },
    title: 'Approve',
    description: 'Check',
  });
  const waiting = await db.tasks.update(scope, {
    taskId: task.taskId,
    expectedRevision: 1,
    patch: {
      confirmation: {
        question: 'Approve?',
        context: 'Draft',
        recommendation: 'Review',
        nextAction: 'Publish',
      },
    },
  });
  assert.equal(waiting.task.state, 'awaiting_confirmation');
  const context = {
    scope,
    principalId: input.ownerPrincipalId,
    requestId: 'request',
    traceId: 'trace',
  };
  const tools = createGoalToolService(db);
  const report = await tools.invoke(context, {
    name: 'goals_publish_progress',
    runId: 'run',
    callId: 'report',
    input: { goalId: goal.goalId, kind: 'update', summary: 'Draft delivered' },
  });
  assert.equal(report.isError, false);
  const change = (state) =>
    tools.invoke(context, {
      name: 'goals_edit',
      runId: 'run',
      callId: state,
      input: edit(goal, { state }),
    });
  assert.equal((await change('achieved')).output.error, 'invalid_transition');
  assert.equal((await change('cancelled')).isError, false);
  assert.equal((await db.goals.get(scope, goal.goalId)).state, 'cancelled');
});

test('deleting a standalone task invalidates earlier completion progress even after restart', async (t) => {
  const dataRoot = await fixture(t);
  let db = await openSqliteStorage({ dataRoot });
  t.after(() => db.close());
  const goal = await db.goals.create(scope, input);
  const { task } = await db.tasks.create(scope, {
    owner: { goalId: goal.goalId },
    title: 'Verify',
    description: 'Check delivery',
  });
  const publish = (operationId) =>
    db.goalProgress.append(scope, {
      subject: { type: 'goal', id: goal.goalId },
      operationId,
      summary: 'Verified',
      content: 'Release report',
      actor: { type: 'agent', id: input.ownerPrincipalId },
      meta: { version: 1, kind: 'update' },
    });
  const finish = () =>
    db.goals.update(scope, {
      ...edit(goal, { state: 'achieved' }),
      requireCompletionEvidence: true,
    });
  const original = await publish('before');
  assert.equal(
    (await db.tasks.delete(scope, { taskId: task.taskId, expectedRevision: task.revision })).status,
    'deleted',
  );
  await db.close();
  db = await openSqliteStorage({ dataRoot });
  assert.deepEqual(await finish(), { status: 'invalid_transition', reason: 'update_required' });
  // A replay of a lost publication receipt still describes the old task set.
  const replay = await publish('before');
  assert.equal(replay.status, 'duplicate');
  assert.equal(replay.progress.progressId, original.progress.progressId);
  assert.deepEqual(await finish(), { status: 'invalid_transition', reason: 'update_required' });
  await publish('after');
  assert.equal((await finish()).status, 'updated');
});

test('independent task creates in two connections can share a goal', async (t) => {
  const dataRoot = await fixture(t);
  const a = await openSqliteStorage({ dataRoot }),
    b = await openSqliteStorage({ dataRoot });
  t.after(async () => {
    await a.close();
    await b.close();
  });
  const { goalId } = await a.goals.create(scope, input);
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? a : b).tasks.create(scope, {
        owner: { goalId },
        title: 'Check ' + i,
        description: 'Verify',
      }),
    ),
  );
  assert.equal((await a.tasks.list(scope, goalId, { limit: 20 })).items.length, 12);
});
