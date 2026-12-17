import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { createTaskConfirmationService } from '../../packages/goals/dist/index.js';
import { createGoalToolService } from '../../packages/tools/dist/index.js';
import { TaskConfirmationReplySchema } from '../../packages/contracts/dist/index.js';

const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'r',
  traceId: 'r',
};
const material = {
  question: '采用单 Agent 验证吗？',
  context: '调查和方案已完成：[方案](/tmp/plan.md)',
  recommendation: '采用单 Agent，影响范围可控。',
  nextAction: '准备隔离测试并验证；不修改线上配置。',
};
async function fixture(t, confirmation = material) {
  const root = await mkdtemp(join(tmpdir(), 'hh-confirmation-'));
  let storage = await openSqliteStorage({ dataRoot: root });
  let conversations = createConversationService({
    storage,
    runtimeProfileId: 'test',
    authorizeDispatch: async () => {},
  });
  t.after(async () => {
    await conversations.close();
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  const main = await conversations.main(context);
  const goal = await storage.goals.create(context.scope, {
    ownerPrincipalId: 'alice',
    homeConversationId: main.conversationId,
    title: '项目跟进',
    description: '完成受托工作',
    kind: 'ongoing',
  });
  const target = await conversations.goal(context, { goalId: goal.goalId, title: goal.title });
  let { task } = await storage.tasks.create(context.scope, {
    owner: { goalId: goal.goalId },
    worker: 'agent',
    title: '查证并解决图片交付问题',
    description: '调查、方案与验证',
    doneWhen: ['完成验证'],
  });
  const tools = createGoalToolService(storage);
  const result = await tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'proposal',
    runId: 'run',
    taskOwner: { goalId: goal.goalId },
    input: {
      taskId: task.taskId,
      expectedRevision: task.revision,
      patch: { confirmation },
    },
  });
  assert.equal(result.isError, false);
  task = result.output;
  const reply = {
    confirmationId: task.confirmation.confirmationId,
    expectedRevision: task.revision,
    decision: 'approve',
    feedback: '',
  };
  return {
    get storage() {
      return storage;
    },
    get conversations() {
      return conversations;
    },
    root,
    goal,
    target,
    task,
    reply,
    tools,
    async reopen() {
      await conversations.close();
      await storage.close();
      storage = await openSqliteStorage({ dataRoot: root });
      conversations = createConversationService({
        storage,
        runtimeProfileId: 'test',
        authorizeDispatch: async () => {},
      });
    },
  };
}
test('old versions, other identities, malformed feedback and agent status bypass are rejected', async (t) => {
  const f = await fixture(t);
  assert.equal(
    TaskConfirmationReplySchema.safeParse({ ...f.reply, decision: 'revise' }).success,
    false,
  );
  for (const patch of [
    { state: 'done' },
    { state: 'closed' },
    { state: 'in_progress' },
    { state: 'open' },
    { worker: 'human' },
  ]) {
    assert.equal(
      (
        await f.storage.tasks.update(context.scope, {
          taskId: f.task.taskId,
          expectedRevision: f.task.revision,
          patch,
        })
      ).status,
      'invalid_transition',
    );
  }
  assert.equal(
    (
      await f.storage.tasks.update(context.scope, {
        taskId: f.task.taskId,
        expectedRevision: f.task.revision,
        patch: { confirmation: { ...material, nextAction: '准备第二版隔离测试' } },
      })
    ).status,
    'updated',
  );
  const service = createTaskConfirmationService(f.storage, f.conversations);
  await assert.rejects(service.respond(context, f.task.taskId, f.reply), /conflict/);
  await assert.rejects(
    service.respond({ ...context, principalId: 'bob' }, f.task.taskId, f.reply),
    /not found/,
  );
  await assert.rejects(
    service.respond(
      { ...context, scope: { ...context.scope, accountId: 'other' } },
      f.task.taskId,
      f.reply,
    ),
    /not found/,
  );
  assert.equal((await f.conversations.snapshot(context)).turns.length, 0);
});
test('lost delivery acknowledgement does not enqueue a second continuation after restart', async (t) => {
  const f = await fixture(t);
  const original = f.conversations;
  const service = createTaskConfirmationService(f.storage, {
    ...original,
    deliver: async (...args) => {
      await original.deliver(...args);
      throw new Error('reply lost');
    },
  });
  const result = await service.respond(context, f.task.taskId, f.reply);
  assert.equal(result.delivery, 'pending');
  await f.reopen();
  await createTaskConfirmationService(f.storage, f.conversations).flush(context);
  assert.equal((await f.conversations.snapshot(context)).turns.length, 1);
});

async function queueDecisions(f, count, owner) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const goal =
      owner ??
      (await f.storage.goals.create(context.scope, {
        ownerPrincipalId: context.principalId,
        homeConversationId: 'main',
        title: 'Goal ' + i,
        description: 'Check',
        kind: 'outcome',
      }));
    const { task } = await f.storage.tasks.create(context.scope, {
      owner: { goalId: goal.goalId },
      title: 'Review ' + i,
      description: 'Review',
    });
    const waiting = await f.storage.tasks.update(context.scope, {
      taskId: task.taskId,
      expectedRevision: 1,
      patch: { confirmation: material },
    });
    const saved = await f.storage.tasks.respondConfirmation(context.scope, {
      taskId: task.taskId,
      principalId: context.principalId,
      expectedRevision: waiting.task.revision,
      confirmationId: waiting.task.confirmation.confirmationId,
      decision: 'approve',
      feedback: '',
    });
    ids.push('task-confirmation:' + saved.receipt.confirmationId);
  }
  return ids;
}

test('a failed confirmation does not strand other decisions and restart retries only pending work', async (t) => {
  const f = await fixture(t);
  const ids = await queueDecisions(f, 5);
  const attempts = [];
  const service = createTaskConfirmationService(f.storage, {
    ...f.conversations,
    deliver: async (ctx, input) => {
      attempts.push(input.clientMessageId);
      if (input.clientMessageId === ids[0]) throw Error('unavailable');
      return f.conversations.deliver(ctx, input);
    },
  });
  await assert.rejects(service.flush(context), /unavailable/);
  assert.deepEqual(new Set(attempts), new Set(ids));
  assert.equal((await f.conversations.snapshot(context)).turns.length, 4);
  await f.reopen();
  const resumed = createTaskConfirmationService(f.storage, f.conversations);
  const send = t.mock.method(f.conversations, 'deliver');
  await resumed.flush(context);
  assert.deepEqual(
    send.mock.calls.map((c) => c.arguments[1].clientMessageId),
    [ids[0]],
  );
  assert.equal((await f.conversations.snapshot(context)).turns.length, 5);
});

test('a held conversation allows other decisions to resume with bounded concurrency', async (t) => {
  const f = await fixture(t);
  const ids = await queueDecisions(f, 10);
  const gate = Promise.withResolvers();
  let active = 0,
    peak = 0;
  const calls = [];
  const service = createTaskConfirmationService(f.storage, {
    ...f.conversations,
    deliver: async (ctx, input) => {
      active++;
      peak = Math.max(peak, active);
      calls.push(input.clientMessageId);
      try {
        if (input.clientMessageId === ids[0]) await gate.promise;
        return await f.conversations.deliver(ctx, input);
      } finally {
        active--;
      }
    },
  });
  const work = Promise.all([service.flush(context), service.flush(context)]);
  try {
    await t.waitFor(
      async () => assert.equal((await f.conversations.snapshot(context)).turns.length, 9),
      { timeout: 5000 },
    );
    assert.ok(peak <= 4);
  } finally {
    gate.resolve();
    await work;
  }
  assert.equal(calls.length, 10);
  assert.equal((await f.conversations.snapshot(context)).turns.length, 10);
});

test('a late scheduled retry cannot redeliver a receipt settled by a concurrent flush', async (t) => {
  const f = await fixture(t);
  const callbacks = [];
  let calls = 0;
  const service = createTaskConfirmationService(
    f.storage,
    {
      ...f.conversations,
      deliver: async (ctx, input) => {
        if (++calls === 1) throw Error('retry');
        return f.conversations.deliver(ctx, input);
      },
    },
    { onPending: (_ctx, _key, retry) => callbacks.push(retry) },
  );
  assert.equal((await service.respond(context, f.task.taskId, f.reply)).delivery, 'pending');
  assert.equal(callbacks.length, 1);
  await service.flush(context);
  await Promise.all([callbacks[0](), callbacks[0]()]);
  assert.equal(calls, 2);
  assert.equal((await f.conversations.snapshot(context)).turns.length, 1);
});

test('recovery preserves order in one conversation and does not dispatch under another principal', async (t) => {
  const f = await fixture(t);
  const ids = await queueDecisions(f, 6, f.goal);
  const sent = [];
  let active = 0,
    peak = 0;
  const service = createTaskConfirmationService(f.storage, {
    ...f.conversations,
    deliver: async (ctx, input) => {
      peak = Math.max(peak, ++active);
      try {
        const r = await f.conversations.deliver(ctx, input);
        sent.push(input.clientMessageId);
        return r;
      } finally {
        active--;
      }
    },
  });
  await service.flush({ ...context, principalId: 'other' });
  assert.equal(sent.length, 0);
  await service.flush(context);
  assert.deepEqual(sent, ids);
  assert.equal(peak, 1);
});

test('an overlapping recovery joins the original decision delivery', async (t) => {
  const f = await fixture(t);
  const start = Promise.withResolvers(),
    release = Promise.withResolvers();
  let calls = 0;
  const service = createTaskConfirmationService(f.storage, {
    ...f.conversations,
    deliver: async (ctx, input) => {
      calls++;
      start.resolve();
      await release.promise;
      return f.conversations.deliver(ctx, input);
    },
  });
  const work = service.respond(context, f.task.taskId, f.reply);
  await start.promise;
  const flush = service.flush(context);
  release.resolve();
  await flush;
  assert.equal((await work).delivery, 'delivered');
  assert.equal(calls, 1);
});
