import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computeAgentDirName, openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import {
  HUMAN_TASK_CREATION_RECEIPTS_COLLECTION,
  HUMAN_TASK_NOTICES_COLLECTION,
  HUMAN_TASK_NOTICES_PENDING_COLLECTION,
} from '../../packages/storage/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import { compileConversationContext } from '../../packages/context/dist/index.js';
import {
  createGoalToolService,
  createOutputToolService,
  goalToolDefinitions,
} from '../../packages/tools/dist/index.js';
import { createPromptService } from '../../packages/prompts/dist/index.js';
import { createSchedulerService } from '../../packages/scheduler/dist/index.js';
import { createUnifiedOutput } from '../../apps/runtime-service/dist/bootstrap/conversations/unified-output.js';
import { createGoalDefaultSchedules } from '../../apps/runtime-service/dist/bootstrap/goals/goal-default-schedules.js';
import { createHumanTaskNoticeSync } from '../../apps/runtime-service/dist/bootstrap/goals/human-task-notice.js';

const context = {
  scope: { tenantId: 'direct-human-task', accountId: 'alice', agentId: 'pa' },
  principalId: 'alice',
  requestId: 'req-1',
  traceId: 'trace-1',
};

async function settledOutput(service, requestId) {
  for (let i = 0; i < 200 && !service.isIdle(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(service.isIdle(), true);
  return service.get(context, requestId);
}

async function openInstance(root, options = {}) {
  let locale = options.locale ?? 'zh-CN';
  let appendMode = options.appendMode ?? 'normal';
  let appendCalls = 0;
  let beforeAppendAttempt = options.beforeAppendAttempt;
  const storage = await openSqliteStorage({ dataRoot: root });
  const rawConversations = createConversationService({
    storage,
    runtimeProfileId: 'test',
    authorizeDispatch: async () => {},
  });
  const conversations = {
    ...rawConversations,
    async appendExternalMessageIf(ctx, appendOptions) {
      let preparedInput = null;
      const message = await rawConversations.appendExternalMessageIf(ctx, {
        async prepare(tx) {
          const input = await appendOptions.prepare(tx);
          if (!input) return null;
          preparedInput = input;
          appendCalls++;
          if (appendMode === 'fail-before-append') {
            throw new Error('simulated_crash_before_append');
          }
          return input;
        },
        async onAppended(tx, appended) {
          if (appendMode === 'legacy-fail-before-receipt') {
            return;
          }
          await appendOptions.onAppended?.(tx, appended);
        },
      });
      if (
        preparedInput &&
        (appendMode === 'fail-after-append' || appendMode === 'legacy-fail-before-receipt')
      ) {
        throw new Error('simulated_crash_after_append');
      }
      return message;
    },
  };
  const humanTaskNotices = createHumanTaskNoticeSync({
    storage,
    conversations,
    locale: () => locale,
    timezone: 'Asia/Shanghai',
    ...(options.now ? { now: options.now } : {}),
    beforeAppendAttempt: async (taskId) => {
      await beforeAppendAttempt?.(taskId);
    },
  });
  const tools = createGoalToolService(storage, {
    async taskOwner(ctx, origin) {
      const conv = await rawConversations.get(ctx, origin.conversationId);
      return conv.purpose === 'goal'
        ? { goalId: conv.goalId }
        : { conversationId: conv.conversationId };
    },
    createTask: humanTaskNotices.createTask,
  });
  return {
    storage,
    conversations: rawConversations,
    wrappedConversations: conversations,
    humanTaskNotices,
    tools,
    getAppendCalls: () => appendCalls,
    setLocale(value) {
      locale = value;
    },
    setAppendMode(mode) {
      appendMode = mode;
    },
    setBeforeAppendAttempt(fn) {
      beforeAppendAttempt = fn;
    },
    async close() {
      await humanTaskNotices.drain();
      await rawConversations.close();
      await storage.close();
    },
  };
}

async function setup(t, locale = 'zh-CN') {
  const root = await mkdtemp(join(tmpdir(), 'hh-direct-human-task-'));
  const instance = await openInstance(root, { locale });
  let closed = false;
  const closeCurrent = async () => {
    if (closed) return;
    closed = true;
    await instance.close();
  };
  t.after(async () => {
    await closeCurrent();
    await rm(root, { recursive: true, force: true });
  });
  const main = await instance.conversations.main(context);
  const goal = await instance.storage.goals.create(context.scope, {
    ownerPrincipalId: context.principalId,
    homeConversationId: main.conversationId,
    title: '版本发布跟进',
    description: '跟踪发布前的待办与阻塞项',
    kind: 'ongoing',
  });
  const goalConversation = await instance.conversations.goal(context, {
    goalId: goal.goalId,
    title: goal.title,
  });
  return {
    root,
    ...instance,
    main,
    goal,
    goalConversation,
    close: closeCurrent,
  };
}

test('Goal background human task creation syncs one concise idempotent notice to Main without waking Main or entering queued context', async (t) => {
  const f = await setup(t, 'zh-CN');
  const origin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'goal-bg-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-1', summary: 'event' },
  };
  const input = {
    worker: 'human',
    title: '发送发版公告',
    description: '在 [发布群](https://im.example.com/chat/100) 发出正式公告。',
    dueAt: { date: '2026-12-25', time: '18:00', timezone: 'Asia/Shanghai' },
    checkAt: { date: '2026-12-25', time: '15:00', timezone: 'Asia/Shanghai' },
  };

  const first = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-1',
    runId: origin.runId,
    origin,
    input,
  });
  assert.equal(first.isError, false);
  assert.equal(first.output.syncedToMain, true);
  assert.match(first.output.note, /already sent to Main chat/i);
  assert.match(first.output.note, /Do not call goals_notify/i);
  assert.equal(f.getAppendCalls(), 1);

  // Persisted delivery receipt must be marked delivered and the pending marker cleared.
  const persistedNotice = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_NOTICES_COLLECTION, first.output.taskId),
  );
  assert.equal(persistedNotice?.value.status, 'delivered');
  assert.ok(persistedNotice?.value.messageId);
  const pendingPage = await f.storage.transaction(context, (tx) =>
    tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
  );
  assert.equal(pendingPage.items.length, 0);

  // Replay with the same runId + callId observes the persisted receipt, confirms syncedToMain, and does not re-append.
  const replay = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-1',
    runId: origin.runId,
    origin,
    input,
  });
  assert.equal(replay.isError, false);
  assert.equal(replay.output.taskId, first.output.taskId);
  assert.equal(replay.output.syncedToMain, true);
  assert.equal(f.getAppendCalls(), 1);

  // Main must receive exactly one visible notice and ZERO turns (never woken for an LLM turn).
  const snapshot = await f.conversations.snapshot(context);
  assert.equal(snapshot.turns.length, 0);
  const mainMessages = snapshot.messages.filter((m) => m.conversationId === f.main.conversationId);
  assert.equal(mainMessages.length, 1);
  assert.equal(mainMessages[0].sourceRef, `task-created:${first.output.taskId}`);
  assert.equal(mainMessages[0].messageId, persistedNotice.value.messageId);
  assert.equal(
    mainMessages[0].text,
    '已记待办「发送发版公告」（版本发布跟进 · 截止 12-25 18:00 · [去处理](https://im.example.com/chat/100)）',
  );

  // output-context (outputMessages) must recognize task-created: even when hidden system receipts exist.
  for (let i = 0; i < 15; i++) {
    await f.conversations.appendExternalMessage(context, {
      conversationId: f.main.conversationId,
      messageKey: `receipt-${i}`,
      sourceRef: `output-receipt:r-${i}`,
      text: `Hidden receipt ${i}`,
    });
  }
  const outputMessages = await f.conversations.outputMessages(context, {
    conversationId: f.main.conversationId,
    refs: [],
  });
  assert.equal(outputMessages.length, 1);
  assert.equal(outputMessages[0].messageId, mainMessages[0].messageId);
  assert.match(outputMessages[0].text, /已记待办「发送发版公告」/);

  // decisionState must also include recent task-created: notices through the single decision index query.
  const decision = await f.conversations.decisionState(context, f.main.conversationId);
  assert.equal(decision.recentMessages.length, 1);
  assert.equal(decision.recentMessages[0].sourceRef, `task-created:${first.output.taskId}`);
  assert.match(decision.recentMessages[0].text, /已记待办「发送发版公告」/);

  // Verify the real SQLite v2 pa-main.sqlite uses records_chat_message_decision without temp B-tree sort.
  const mainDbPath = join(
    f.storage.databasePath,
    'agents',
    computeAgentDirName(context.scope),
    'pa-main.sqlite',
  );
  const probeDb = new DatabaseSync(mainDbPath, { readOnly: true });
  try {
    const plan = probeDb
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id,revision,value FROM records INDEXED BY records_chat_message_decision
         WHERE tenant=? AND account=? AND agent=? AND collection='conversation-messages'
           AND json_extract(value,'$.conversationId')=?
           AND json_extract(value,'$.transcriptOnly') IS NOT 1
           AND (json_extract(value,'$.role')<>'system'
             OR json_extract(value,'$.sourceRef') GLOB 'goal:*'
             OR json_extract(value,'$.sourceRef') GLOB 'speak:*'
             OR json_extract(value,'$.sourceRef') GLOB 'task-created:*')
         ORDER BY json_extract(value,'$.seq') DESC LIMIT ?`,
      )
      .all(
        context.scope.tenantId,
        context.scope.accountId,
        context.scope.agentId,
        f.main.conversationId,
        13,
      )
      .map((row) => String(row.detail));
    assert.ok(
      plan.some((line) => line.includes('USING INDEX records_chat_message_decision')),
      `Expected index scan on records_chat_message_decision, got: ${plan.join(' | ')}`,
    );
    assert.equal(
      plan.some((line) => line.includes('USE TEMP B-TREE FOR ORDER BY')),
      false,
      `Unexpected temp B-tree sort: ${plan.join(' | ')}`,
    );
  } finally {
    probeDb.close();
  }

  // Also verify an existing pre-0040 SQLite v2 pa-main.sqlite works on read-first open and auto-upgrades on write open.
  await f.close();
  const downgradeDb = new DatabaseSync(mainDbPath);
  try {
    downgradeDb.exec(`
      DROP INDEX IF EXISTS records_chat_message_decision;
      CREATE INDEX records_chat_message_decision ON records (
        tenant,account,agent,json_extract(value,'$.conversationId'),json_extract(value,'$.seq')
      ) WHERE collection='conversation-messages' AND (
        json_extract(value,'$.role')<>'system'
        OR json_extract(value,'$.sourceRef') GLOB 'goal:*'
        OR json_extract(value,'$.sourceRef') GLOB 'speak:*'
      );
    `);
  } finally {
    downgradeDb.close();
  }
  const reopened = await openInstance(f.root, { locale: 'zh-CN' });
  t.after(() => reopened.close());
  // Read-only path before any write must NOT fail with "cannot use index" and still returns the task-created notice.
  const preWriteOutput = await reopened.conversations.outputMessages(context, {
    conversationId: f.main.conversationId,
    refs: [],
  });
  assert.equal(preWriteOutput.length, 1);
  assert.equal(preWriteOutput[0].messageId, mainMessages[0].messageId);
  // First write opens pa-main.sqlite RW and automatically upgrades records_chat_message_decision in place.
  await reopened.conversations.appendExternalMessage(context, {
    conversationId: f.main.conversationId,
    messageKey: 'post-reopen-trigger',
    sourceRef: 'output-receipt:post-reopen',
    text: 'Trigger RW open',
  });
  const upgradedProbe = new DatabaseSync(mainDbPath, { readOnly: true });
  try {
    const idx = upgradedProbe
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'records_chat_message_decision'",
      )
      .get();
    assert.match(String(idx?.sql ?? ''), /'task-created:\*'/);
  } finally {
    upgradedProbe.close();
  }

  // Main's conversation context compilation must NOT pull task-created: into queued pending events.
  const nextUserTrigger = {
    messageId: 'u-next',
    conversationId: f.main.conversationId,
    seq: mainMessages[0].seq + 1,
    role: 'user',
    text: '今天还有什么安排？',
    createdAt: new Date().toISOString(),
  };
  const pack = await compileConversationContext(context, {
    conversation: f.main,
    trigger: nextUserTrigger,
    messages: [mainMessages[0], nextUserTrigger],
    binding: { acceptedThroughSeq: 0 },
  });
  assert.doesNotMatch(pack.continuation, /已记待办「发送发版公告」/);
  assert.doesNotMatch(pack.continuation, /Non-user message/);
});

test('Goal background crash after createTask commits and before appendExternalMessage commits converges to one task and one Main notice on restart and replay', async (t) => {
  const f = await setup(t, 'zh-CN');
  const origin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'crash-before-append-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-crash-1', summary: 'event' },
  };
  const inputA = {
    worker: 'human',
    title: '审批灰度放量',
    description: '打开 [审批单](https://approve.example.com/101) 确认。',
    dueAt: { date: '2026-12-26', time: '16:00', timezone: 'Asia/Shanghai' },
    checkAt: null,
  };
  const inputB = {
    worker: 'human',
    title: '核对回滚预案',
    description: '查看 [预案](https://docs.example.com/rollback)。',
    dueAt: null,
    checkAt: null,
  };

  // Crash window 1: tasks.create commits atomically with pending notice intent, then crashes before append commits.
  f.setAppendMode('fail-before-append');
  const crashA = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-a',
    runId: origin.runId,
    origin,
    input: inputA,
  });
  assert.equal(crashA.isError, false);
  assert.equal(crashA.output.syncedToMain, undefined);

  const crashB = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-b',
    runId: origin.runId,
    origin,
    input: inputB,
  });
  assert.equal(crashB.isError, false);
  assert.equal(crashB.output.syncedToMain, undefined);

  // Confirm both tasks and pending intents committed, while Main still has 0 notices.
  const beforeRestart = await f.conversations.snapshot(context);
  assert.equal(
    beforeRestart.messages.filter((m) => m.conversationId === f.main.conversationId).length,
    0,
  );
  const pendingBefore = await f.storage.transaction(context, (tx) =>
    tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
  );
  assert.equal(pendingBefore.items.length, 2);

  // Rename Goal title and close runtime to simulate a full process restart with locale & metadata drift.
  await f.storage.goals.update(context.scope, {
    goalId: f.goal.goalId,
    expectedRevision: f.goal.revision,
    patch: { title: 'Renamed Release Goal' },
  });
  await f.close();

  const restarted = await openInstance(f.root, { locale: 'en' });
  t.after(() => restarted.close());

  // Path B: replay call-b BEFORE startup resume -> reconciles pending intent despite replayed:true, using frozen text.
  const replayB = await restarted.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-b',
    runId: origin.runId,
    origin,
    input: inputB,
  });
  assert.equal(replayB.isError, false);
  assert.equal(replayB.output.taskId, crashB.output.taskId);
  assert.equal(replayB.output.syncedToMain, true);
  assert.equal(restarted.getAppendCalls(), 1);

  // Path A: startup resume reconciles call-a independently even without any tool replay, and skips already-delivered call-b.
  await restarted.humanTaskNotices.resume(context);
  assert.equal(restarted.getAppendCalls(), 2);

  // Replaying call-a afterwards observes the delivered receipt without duplicating.
  const replayA = await restarted.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'call-a',
    runId: origin.runId,
    origin,
    input: inputA,
  });
  assert.equal(replayA.isError, false);
  assert.equal(replayA.output.taskId, crashA.output.taskId);
  assert.equal(replayA.output.syncedToMain, true);
  assert.equal(restarted.getAppendCalls(), 2);

  // Converged state: 2 tasks total, 1 Main notice per task with original frozen zh-CN text, 0 pending markers.
  const tasksPage = await restarted.storage.tasks.list(context.scope, f.goal.goalId, { limit: 20 });
  assert.equal(tasksPage.items.length, 2);
  const afterRestart = await restarted.conversations.snapshot(context);
  const mainMessages = afterRestart.messages.filter(
    (m) => m.conversationId === f.main.conversationId,
  );
  assert.equal(mainMessages.length, 2);
  const msgA = mainMessages.find((m) => m.sourceRef === `task-created:${crashA.output.taskId}`);
  const msgB = mainMessages.find((m) => m.sourceRef === `task-created:${crashB.output.taskId}`);
  assert.equal(
    msgA?.text,
    '已记待办「审批灰度放量」（版本发布跟进 · 截止 12-26 16:00 · [去处理](https://approve.example.com/101)）',
  );
  assert.equal(
    msgB?.text,
    '已记待办「核对回滚预案」（版本发布跟进 · [去处理](https://docs.example.com/rollback)）',
  );
  const pendingAfter = await restarted.storage.transaction(context, (tx) =>
    tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
  );
  assert.equal(pendingAfter.items.length, 0);
});

test('Goal background crash after appendExternalMessage commits and before delivery receipt/tool return converges without duplicates or digest conflicts', async (t) => {
  const f = await setup(t, 'zh-CN');
  const origin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'crash-after-append-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-crash-2', summary: 'event' },
  };
  const inputA = {
    worker: 'human',
    title: '签署安全评估表',
    description: '前往 [评估表](https://sec.example.com/form/1) 签署。',
    dueAt: { date: '2026-12-27', time: '11:00', timezone: 'Asia/Shanghai' },
    checkAt: null,
  };
  const inputB = {
    worker: 'human',
    title: '确认监控告警阈值',
    description: '查看 [告警面板](https://obs.example.com/alerts)。',
    dueAt: null,
    checkAt: null,
  };

  // Crash window 2a: atomic append+receipt commits durably, then Runtime crashes before returning tool result.
  f.setAppendMode('fail-after-append');
  const crashA = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'after-a',
    runId: origin.runId,
    origin,
    input: inputA,
  });
  assert.equal(crashA.isError, false);
  assert.equal(crashA.output.syncedToMain, undefined);

  // Crash window 2b: external message committed while notice record remained pending (pre-atomic recovery path).
  f.setAppendMode('legacy-fail-before-receipt');
  const crashB = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'after-b',
    runId: origin.runId,
    origin,
    input: inputB,
  });
  assert.equal(crashB.isError, false);
  assert.equal(crashB.output.syncedToMain, undefined);

  // Main ALREADY has both messages: A is atomically delivered, B is still pending (legacy partial state).
  const beforeRestart = await f.conversations.snapshot(context);
  const preMessages = beforeRestart.messages.filter(
    (m) => m.conversationId === f.main.conversationId,
  );
  assert.equal(preMessages.length, 2);
  const noticeA = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_NOTICES_COLLECTION, crashA.output.taskId),
  );
  assert.equal(noticeA?.value.status, 'delivered');
  const noticeB = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_NOTICES_COLLECTION, crashB.output.taskId),
  );
  assert.equal(noticeB?.value.status, 'pending');

  // Drift both Goal title and display language before restarting.
  await f.storage.goals.update(context.scope, {
    goalId: f.goal.goalId,
    expectedRevision: f.goal.revision,
    patch: { title: 'Post-Crash Goal Title' },
  });
  await f.close();

  const restarted = await openInstance(f.root, { locale: 'en' });
  t.after(() => restarted.close());

  // Path A: tool replay reconciles using frozen text -> idempotent hit on task-created:<taskId>, marks delivered, returns syncedToMain:true.
  const replayA = await restarted.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'after-a',
    runId: origin.runId,
    origin,
    input: inputA,
  });
  assert.equal(replayA.isError, false);
  assert.equal(replayA.output.taskId, crashA.output.taskId);
  assert.equal(replayA.output.syncedToMain, true);

  // Path B: startup resume reconciles after-b using frozen text -> idempotent hit, marks delivered, no conflict or duplicate.
  await restarted.humanTaskNotices.resume(context);

  const replayB = await restarted.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'after-b',
    runId: origin.runId,
    origin,
    input: inputB,
  });
  assert.equal(replayB.isError, false);
  assert.equal(replayB.output.taskId, crashB.output.taskId);
  assert.equal(replayB.output.syncedToMain, true);

  // Converged state: exact same 2 tasks, exact same 2 Main messageIds, both notices marked delivered, 0 pending markers.
  const tasksPage = await restarted.storage.tasks.list(context.scope, f.goal.goalId, { limit: 20 });
  assert.equal(tasksPage.items.length, 2);
  const afterRestart = await restarted.conversations.snapshot(context);
  const postMessages = afterRestart.messages.filter(
    (m) => m.conversationId === f.main.conversationId,
  );
  assert.equal(postMessages.length, 2);
  assert.deepEqual(
    postMessages.map((m) => m.messageId),
    preMessages.map((m) => m.messageId),
  );
  for (const taskId of [crashA.output.taskId, crashB.output.taskId]) {
    const receipt = await restarted.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_COLLECTION, taskId),
    );
    assert.equal(receipt?.value.status, 'delivered');
    assert.ok(receipt?.value.messageId);
  }
  const pendingAfter = await restarted.storage.transaction(context, (tx) =>
    tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
  );
  assert.equal(pendingAfter.items.length, 0);
});

test('non-Goal-background creations do not trigger host sync; Main background guides human_task_created with itemRef and sync failure falls back cleanly', async (t) => {
  const f = await setup(t, 'en');
  const baseInput = {
    worker: 'human',
    title: 'Confirm vendor contract',
    description: 'Check [Contract](https://docs.example.com/contract-1).',
    dueAt: null,
    checkAt: null,
  };

  // 1. Goal user-initiated turn -> no host sync, no extra note.
  const goalHuman = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'goal-human',
    runId: 'run-goal-human',
    origin: {
      conversationId: f.goalConversation.conversationId,
      runId: 'run-goal-human',
      goalSession: true,
      trigger: { kind: 'human', messageId: 'm-1' },
    },
    input: baseInput,
  });
  assert.equal(goalHuman.isError, false);
  assert.equal(goalHuman.output.syncedToMain, undefined);
  assert.equal(goalHuman.output.note, undefined);

  // 2. Main user-initiated turn -> no host sync, no creation receipt, no extra note.
  const mainHuman = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'main-human',
    runId: 'run-main-human',
    origin: {
      conversationId: f.main.conversationId,
      runId: 'run-main-human',
      trigger: { kind: 'human', messageId: 'm-2' },
    },
    input: baseInput,
  });
  assert.equal(mainHuman.isError, false);
  assert.equal(mainHuman.output.syncedToMain, undefined);
  assert.equal(mainHuman.output.note, undefined);
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, mainHuman.output.taskId),
    ),
    null,
    'foreground human chat must not persist a dead human-task creation receipt',
  );

  // 3. Main background turn -> no host sync, persists host creation receipt, returns human_task_created + itemRef guidance note.
  const mainBg = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'main-bg',
    runId: 'run-main-bg',
    origin: {
      conversationId: f.main.conversationId,
      runId: 'run-main-bg',
      trigger: { kind: 'event', sourceId: 'evt-2', summary: 'event' },
    },
    input: baseInput,
  });
  assert.equal(mainBg.isError, false);
  assert.equal(mainBg.output.syncedToMain, undefined);
  assert.match(mainBg.output.note, /content\.purpose=human_task_created/);
  assert.match(mainBg.output.note, new RegExp(mainBg.output.taskId));
  const creationReceipt = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, mainBg.output.taskId),
  );
  assert.equal(creationReceipt?.value.runId, 'run-main-bg');
  assert.equal(creationReceipt?.value.conversationId, f.main.conversationId);

  // 4. Desktop manual creation (userTaskAction: true) -> no host sync, no creation receipt, no extra note.
  const desktop = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'desktop-1',
    runId: 'desktop',
    taskOwner: { goalId: f.goal.goalId },
    userTaskAction: true,
    input: baseInput,
  });
  assert.equal(desktop.isError, false);
  assert.equal(desktop.output.syncedToMain, undefined);
  assert.equal(desktop.output.note, undefined);
  const desktopReceipt = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, desktop.output.taskId),
  );
  assert.equal(desktopReceipt, null);

  // 5. Goal background agent task -> no host sync.
  const goalBgAgent = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'goal-bg-agent',
    runId: 'run-goal-bg-agent',
    origin: {
      conversationId: f.goalConversation.conversationId,
      runId: 'run-goal-bg-agent',
      goalSession: true,
      trigger: { kind: 'event', sourceId: 'evt-3', summary: 'event' },
    },
    input: { ...baseInput, worker: 'agent' },
  });
  assert.equal(goalBgAgent.isError, false);
  assert.equal(f.getAppendCalls(), 0);

  // 6. Goal background human task when host sync throws -> creation succeeds, omits syncedToMain, asks Goal to use goals_notify.
  f.setAppendMode('fail-before-append');
  const failedSync = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'goal-bg-fail',
    runId: 'run-goal-bg-fail',
    origin: {
      conversationId: f.goalConversation.conversationId,
      runId: 'run-goal-bg-fail',
      goalSession: true,
      trigger: { kind: 'event', sourceId: 'evt-4', summary: 'event' },
    },
    input: baseInput,
  });
  assert.equal(failedSync.isError, false);
  assert.ok(failedSync.output.taskId);
  assert.equal(failedSync.output.syncedToMain, undefined);
  assert.match(failedSync.output.note, /goals_notify/);
  assert.equal(f.getAppendCalls(), 1);
});

test('tasks_edit and tasks_delete emit evidence note for human done, no note for routine edits, and consent note for agent->human, closed, and delete', async (t) => {
  const f = await setup(t);
  const origin = {
    conversationId: f.main.conversationId,
    runId: 'edit-run',
    trigger: { kind: 'human', messageId: 'm-edit' },
  };
  const createdHuman = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'c-human',
    runId: origin.runId,
    origin,
    input: {
      worker: 'human',
      title: 'Send weekly report',
      description: 'Draft and send report',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(createdHuman.isError, false);
  const humanId = createdHuman.output.taskId;

  // Routine description/checkAt edit -> NO note.
  const descEdit = await f.tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'e-desc',
    runId: origin.runId,
    origin,
    input: {
      taskId: humanId,
      expectedRevision: 1,
      patch: {
        description: 'Updated scope and [Doc](https://docs.example.com/weekly)',
        checkAt: { date: '2026-12-26', time: '15:00', timezone: 'Asia/Shanghai' },
      },
    },
  });
  assert.equal(descEdit.isError, false);
  assert.equal(descEdit.output.note, undefined);

  // Marking worker=human done -> evidence note (NO rollback warning).
  const doneEdit = await f.tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'e-done',
    runId: origin.runId,
    origin,
    input: {
      taskId: humanId,
      expectedRevision: descEdit.output.revision,
      patch: { state: 'done' },
    },
  });
  assert.equal(doneEdit.isError, false);
  assert.match(doneEdit.output.note, /verified completion evidence/i);
  assert.doesNotMatch(doneEdit.output.note, /restore the prior state/i);

  // Setting worker=human to closed -> consent rollback warning retained.
  const closedEdit = await f.tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'e-closed',
    runId: origin.runId,
    origin,
    input: {
      taskId: humanId,
      expectedRevision: doneEdit.output.revision,
      patch: { state: 'closed' },
    },
  });
  assert.equal(closedEdit.isError, false);
  assert.match(closedEdit.output.note, /explicitly agreed/i);

  // Reassigning agent -> human -> consent rollback warning retained.
  const createdAgent = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'c-agent',
    runId: origin.runId,
    origin,
    input: {
      worker: 'agent',
      title: 'Check logs',
      description: 'Investigate warning spikes',
      dueAt: null,
      checkAt: null,
    },
  });
  const reassign = await f.tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'e-reassign',
    runId: origin.runId,
    origin,
    input: {
      taskId: createdAgent.output.taskId,
      expectedRevision: 1,
      patch: { worker: 'human' },
    },
  });
  assert.equal(reassign.isError, false);
  assert.match(reassign.output.note, /explicitly agreed/i);

  // Deleting worker=human -> consent rollback warning retained.
  const deleted = await f.tools.invoke(context, {
    name: 'tasks_delete',
    callId: 'd-human',
    runId: origin.runId,
    origin,
    input: {
      taskId: humanId,
      expectedRevision: closedEdit.output.revision,
    },
  });
  assert.equal(deleted.isError, false);
  assert.match(deleted.output.note, /explicitly agreed/i);
});

test('request_output with human_task_created requires host creation evidence, settles once per saved task, routes unverified notices to normal policy, and keeps legacy human_task_proposal recovery separate', async (t) => {
  const f = await setup(t);
  let reviewerCalls = 0;
  const outputConversations = {
    ...f.conversations,
    async main(ctx) {
      const main = await f.conversations.main(ctx);
      return { ...main, runtimeProfileId: 'test', runtimeModel: { id: 'mock-reviewer' } };
    },
  };
  const outputs = createUnifiedOutput({
    storage: f.storage,
    conversations: outputConversations,
    scheduler: () => ({ clock: { schedule() {}, cancel() {} } }),
    runtimes: {
      nativeInferenceModels: async () => [],
      complete: async () => {
        reviewerCalls++;
        return JSON.stringify({ decision: 'suppress', reason: 'normal_review_policy' });
      },
    },
  });
  t.after(() => outputs.close());
  // Enforce strict quiet hours, zero dailyLimit, and long cooldown to prove verified inapp bypass.
  await outputs.settings(context, {
    quietEnabled: true,
    quietStart: 0,
    quietEnd: 23,
    dailyLimit: 0,
    cooldownMinutes: 60,
  });

  const outputTool = createOutputToolService(outputs);
  const mainBgOrigin = {
    conversationId: f.main.conversationId,
    runId: 'main-bg-output',
    trigger: { kind: 'event', sourceId: 'evt-bg', summary: 'event' },
  };
  const otherMainBgOrigin = {
    conversationId: f.main.conversationId,
    runId: 'main-bg-other-run',
    trigger: { kind: 'event', sourceId: 'evt-bg-2', summary: 'event' },
  };

  // 1. New model input rejects retired human_task_proposal.
  const rejectedLegacyInput = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'legacy-input',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      reason: 'update',
      content: { type: 'text', text: 'Add to-do?', purpose: 'human_task_proposal' },
    },
  });
  assert.equal(rejectedLegacyInput.isError, true);
  assert.equal(rejectedLegacyInput.output.error, 'invalid_input');

  // 2. Goal session cannot use content.purpose=human_task_created.
  const goalAttempt = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'goal-purpose',
    runId: 'goal-run',
    origin: {
      conversationId: f.goalConversation.conversationId,
      runId: 'goal-run',
      goalSession: true,
      trigger: { kind: 'event', sourceId: 'evt-g', summary: 'event' },
    },
    input: {
      reason: 'update',
      content: { type: 'text', text: 'Created task', purpose: 'human_task_created' },
    },
  });
  assert.equal(goalAttempt.isError, true);
  assert.equal(goalAttempt.output.error, 'forbidden');
  assert.equal(goalAttempt.output.message, 'proposal_requires_main');

  // 3. Valid Main background human task creation + matching itemRef -> host-verified inapp bypass, delivers once.
  const createdTask = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-human-1',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      worker: 'human',
      title: '回复财务邮件',
      description: '确认 Q4 预算明细',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(createdTask.isError, false);
  const taskId = createdTask.output.taskId;

  const createdNotice = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'main-created-1',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: taskId },
      content: {
        type: 'text',
        text: '已记待办「回复财务邮件」',
        purpose: 'human_task_created',
      },
    },
  });
  assert.equal(createdNotice.isError, false);
  const settled = await settledOutput(outputs, createdNotice.output.requestId);
  assert.equal(settled.decision, 'inapp');
  assert.equal(settled.reason, 'human_task_created');
  assert.equal(settled.status, 'written');
  assert.equal(reviewerCalls, 0);

  const visibleMainMessages = async () =>
    (await f.conversations.snapshot(context)).messages.filter(
      (m) =>
        m.conversationId === f.main.conversationId &&
        !(m.sourceRef ?? '').startsWith('output-receipt:'),
    );
  assert.equal((await visibleMainMessages()).length, 1);

  // 4. Duplicate human_task_created requests for the same saved task (different wording & callId) do not create another notice.
  const duplicateNotice = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'main-created-1-dup',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: taskId },
      content: {
        type: 'text',
        text: '再提醒一次：已记待办「回复财务邮件」',
        purpose: 'human_task_created',
      },
    },
  });
  assert.equal(duplicateNotice.isError, false);
  const dupSettled = await settledOutput(outputs, duplicateNotice.output.requestId);
  assert.equal(dupSettled.mergedInto, createdNotice.output.requestId);
  assert.equal(dupSettled.status, 'written');
  assert.equal(reviewerCalls, 0);
  assert.equal((await visibleMainMessages()).length, 1);

  // Concurrent duplicate requests for a second saved human task also settle to exactly one Main notice.
  const createdTask2 = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-human-2',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      worker: 'human',
      title: '核对合同条款',
      description: '查看法务修订意见',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(createdTask2.isError, false);
  const [race1, race2] = await Promise.all([
    outputTool.invoke(context, {
      name: 'request_output',
      callId: 'race-a',
      runId: mainBgOrigin.runId,
      origin: mainBgOrigin,
      input: {
        reason: 'update',
        itemRef: { type: 'task', id: createdTask2.output.taskId },
        content: { type: 'text', text: '已记待办「核对合同条款」', purpose: 'human_task_created' },
      },
    }),
    outputTool.invoke(context, {
      name: 'request_output',
      callId: 'race-b',
      runId: mainBgOrigin.runId,
      origin: mainBgOrigin,
      input: {
        reason: 'update',
        itemRef: { type: 'task', id: createdTask2.output.taskId },
        content: {
          type: 'text',
          text: '补充通知：已记待办「核对合同条款」',
          purpose: 'human_task_created',
        },
      },
    }),
  ]);
  assert.equal(race1.isError, false);
  assert.equal(race2.isError, false);
  const [settledRace1, settledRace2] = await Promise.all([
    settledOutput(outputs, race1.output.requestId),
    settledOutput(outputs, race2.output.requestId),
  ]);
  assert.equal(settledRace1.status, 'written');
  assert.equal(settledRace2.status, 'written');
  assert.equal(
    Boolean(settledRace1.mergedInto) !== Boolean(settledRace2.mergedInto),
    true,
    'exactly one concurrent duplicate should merge into the other',
  );
  assert.equal(reviewerCalls, 0);
  assert.equal((await visibleMainMessages()).length, 2);

  // 5. Notices without matching creation evidence fall back to the normal output review policy (no inapp bypass):
  // 5a. Missing itemRef -> normal reviewer runs and suppresses.
  const missingRef = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-missing-ref',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      content: { type: 'text', text: '假装创建了待办', purpose: 'human_task_created' },
    },
  });
  assert.equal(missingRef.isError, false);
  const missingRefSettled = await settledOutput(outputs, missingRef.output.requestId);
  assert.equal(missingRefSettled.decision, 'suppress');
  assert.equal(missingRefSettled.reason, 'normal_review_policy');
  assert.equal(missingRefSettled.status, 'suppressed');
  assert.equal(reviewerCalls, 1);

  // 5b. Nonexistent task itemRef -> denied by normal output policy (item_not_found).
  const missingTask = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-nonexistent-task',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: 'nonexistent-task-id' },
      content: { type: 'text', text: '不存在的待办', purpose: 'human_task_created' },
    },
  });
  assert.equal(missingTask.isError, true);
  assert.equal(missingTask.output.error, 'forbidden');
  assert.equal(missingTask.output.message, 'item_not_found');

  // 5c. Wrong run (referencing taskId created in mainBgOrigin from otherMainBgOrigin) -> normal output policy runs.
  const wrongRun = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-wrong-run',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: taskId },
      content: { type: 'text', text: '跨 run 引用已保存的待办', purpose: 'human_task_created' },
    },
  });
  assert.equal(wrongRun.isError, false);
  const wrongRunSettled = await settledOutput(outputs, wrongRun.output.requestId);
  assert.equal(wrongRunSettled.decision, 'suppress');
  assert.equal(wrongRunSettled.reason, 'normal_review_policy');
  assert.equal(reviewerCalls, 2);

  // 5d. Non-human task (worker=agent created in the same Main background run) -> normal output policy runs.
  const agentTask = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-agent-same-run',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      worker: 'agent',
      title: '自动巡检脚本',
      description: 'Agent 自己执行的任务',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(agentTask.isError, false);
  const nonHuman = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-agent-task',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: agentTask.output.taskId },
      content: {
        type: 'text',
        text: '把 agent 任务伪装成 human_task_created',
        purpose: 'human_task_created',
      },
    },
  });
  assert.equal(nonHuman.isError, false);
  const nonHumanSettled = await settledOutput(outputs, nonHuman.output.requestId);
  assert.equal(nonHumanSettled.decision, 'suppress');
  assert.equal(nonHumanSettled.reason, 'normal_review_policy');
  assert.equal(reviewerCalls, 3);

  // 5e. Task owned by another conversation (Goal session human task) -> normal output policy runs.
  const goalOwnedHuman = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-goal-human',
    runId: 'goal-bg-other',
    origin: {
      conversationId: f.goalConversation.conversationId,
      runId: 'goal-bg-other',
      goalSession: true,
      trigger: { kind: 'human', messageId: 'm-g' },
    },
    input: {
      worker: 'human',
      title: 'Goal 内人类待办',
      description: '归属 Goal 会话',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(goalOwnedHuman.isError, false);
  const wrongConversation = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-goal-task',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: goalOwnedHuman.output.taskId },
      content: { type: 'text', text: '引用 Goal 待办', purpose: 'human_task_created' },
    },
  });
  assert.equal(wrongConversation.isError, false);
  const wrongConvSettled = await settledOutput(outputs, wrongConversation.output.requestId);
  assert.equal(wrongConvSettled.decision, 'suppress');
  assert.equal(wrongConvSettled.reason, 'normal_review_policy');
  assert.equal(reviewerCalls, 4);

  // 5f. Desktop manual human task (userTaskAction: true, no host Main-run receipt) -> normal output policy runs.
  const desktopHuman = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-desktop-human',
    runId: 'desktop',
    taskOwner: { conversationId: f.main.conversationId },
    userTaskAction: true,
    input: {
      worker: 'human',
      title: '桌面手动新建待办',
      description: '手动建的待办',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(desktopHuman.isError, false);
  const desktopAttempt = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-desktop-task',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: desktopHuman.output.taskId },
      content: { type: 'text', text: '引用桌面手动待办', purpose: 'human_task_created' },
    },
  });
  assert.equal(desktopAttempt.isError, false);
  const desktopSettled = await settledOutput(outputs, desktopAttempt.output.requestId);
  assert.equal(desktopSettled.decision, 'suppress');
  assert.equal(desktopSettled.reason, 'normal_review_policy');
  assert.equal(reviewerCalls, 5);

  // 5g. Human task reassigned to worker=agent in the same run before request_output -> normal output policy runs.
  const reassignedTask = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'create-then-reassign',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      worker: 'human',
      title: '先建人后改机任务',
      description: '稍后改派为 agent',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(reassignedTask.isError, false);
  const toAgent = await f.tools.invoke(context, {
    name: 'tasks_edit',
    callId: 'edit-to-agent',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      taskId: reassignedTask.output.taskId,
      expectedRevision: 1,
      patch: { worker: 'agent' },
    },
  });
  assert.equal(toAgent.isError, false);
  const reassignedAttempt = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'unverified-reassigned-task',
    runId: otherMainBgOrigin.runId,
    origin: otherMainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: reassignedTask.output.taskId },
      content: { type: 'text', text: '已改派为 agent 的任务', purpose: 'human_task_created' },
    },
  });
  assert.equal(reassignedAttempt.isError, false);
  const reassignedSettled = await settledOutput(outputs, reassignedAttempt.output.requestId);
  assert.equal(reassignedSettled.decision, 'suppress');
  assert.equal(reassignedSettled.reason, 'normal_review_policy');
  assert.equal(reviewerCalls, 6);

  // None of the unverified attempts wrote a Main message.
  assert.equal((await visibleMainMessages()).length, 2);

  // 6. Historical persisted human_task_proposal record recovery remains separate from the new receipt check and works unchanged.
  const legacyPersisted = await outputs.request(
    context,
    {
      reason: 'update',
      content: {
        type: 'text',
        text: 'Legacy proposal record',
        purpose: 'human_task_proposal',
      },
    },
    { origin: otherMainBgOrigin, callId: 'legacy-persisted' },
  );
  const legacySettled = await settledOutput(outputs, legacyPersisted.requestId);
  assert.equal(legacySettled.decision, 'inapp');
  assert.equal(legacySettled.reason, 'human_task_proposal');
  assert.equal(legacySettled.status, 'written');
  assert.equal(reviewerCalls, 6);
  assert.equal((await visibleMainMessages()).length, 3);

  // Also verify cold resume of a pre-existing persisted `accepted` legacy human_task_proposal record.
  const resumedLegacyId = 'legacy-persisted-resume-record';
  await f.storage.transaction(context, (tx) =>
    tx.put('output-requests', {
      id: resumedLegacyId,
      expectedRevision: null,
      value: {
        requestId: resumedLegacyId,
        version: 1,
        principalId: context.principalId,
        origin: otherMainBgOrigin,
        callId: 'legacy-resume-call',
        input: {
          reason: 'update',
          content: {
            type: 'text',
            text: 'Recovered legacy proposal after restart',
            purpose: 'human_task_proposal',
          },
        },
        direct: false,
        evidenceVersion: 'legacy-hash',
        fingerprint: 'legacy-fp',
        createdAt: new Date().toISOString(),
        notifiedVersion: 0,
        status: 'accepted',
        reason: 'accepted',
        deliveries: [],
      },
    }),
  );
  // Compute matching evidenceVersion via resolve so recovery proceeds through process() as on real restart.
  const realEvidenceHash = (
    await f.storage.transaction(context, (tx) =>
      tx.get('output-requests', legacyPersisted.requestId),
    )
  ).value.evidenceVersion;
  await f.storage.transaction(context, async (tx) => {
    const row = await tx.get('output-requests', resumedLegacyId);
    await tx.put('output-requests', {
      id: resumedLegacyId,
      expectedRevision: row.revision,
      value: { ...row.value, evidenceVersion: realEvidenceHash },
    });
  });
  await outputs.resume(context);
  const recoveredLegacy = await settledOutput(outputs, resumedLegacyId);
  assert.equal(recoveredLegacy.decision, 'inapp');
  assert.equal(recoveredLegacy.reason, 'human_task_proposal');
  assert.equal(recoveredLegacy.status, 'written');
  assert.equal(reviewerCalls, 6);
  assert.equal((await visibleMainMessages()).length, 4);
});

test('existing unmodified schedule.goal-checkin@1.1.0 upgrades smoothly to 1.2.0 while preserving user-edited instructions', async (t) => {
  const f = await setup(t);
  let locale = 'zh-CN';
  const scheduler = createSchedulerService({
    storage: f.storage,
    ingest: async () => {},
  });
  const defaults = createGoalDefaultSchedules({
    storage: f.storage,
    scheduler,
    conversations: f.conversations,
    goalsRoot: join(f.root, 'goals'),
    displayLanguage: () => locale,
  });
  t.after(async () => {
    await defaults.close();
    await scheduler.close();
  });

  // Enroll default schedules for the first Goal (gets v1.2.0) and downgrade its checkin to v1.1.0 to simulate pre-upgrade state.
  await defaults.created(context, f.goal.goalId);
  const checkin = await scheduler.findByOperationId(
    context,
    `goal-maintenance:${f.goal.goalId}:checkin`,
  );
  assert.ok(checkin);
  assert.match(checkin.instruction, /宿主会自动向主聊发简短提醒/);

  const prompts = createPromptService();
  const v11Text = (
    await prompts.render({
      id: 'schedule.goal-checkin',
      version: '1.1.0',
      variables: {
        goalId: f.goal.goalId,
        conversationId: checkin.source.conversationId,
        workspace: join(f.root, 'goals', f.goal.goalId),
        timezone: checkin.timezone,
      },
    })
  ).text.trim();
  const downgraded = await scheduler.update(context, checkin.scheduleId, checkin.version, {
    instruction: v11Text,
  });
  assert.match(downgraded.instruction, /尤其不能自行给用户建 human Task/);

  // Create a second Goal with a user-edited checkin instruction.
  const customGoal = await f.storage.goals.create(context.scope, {
    ownerPrincipalId: context.principalId,
    homeConversationId: f.main.conversationId,
    title: '自定义巡检目标',
    description: '用户手动编辑过巡检提示词',
    kind: 'ongoing',
  });
  await defaults.created(context, customGoal.goalId);
  const customCheckin = await scheduler.findByOperationId(
    context,
    `goal-maintenance:${customGoal.goalId}:checkin`,
  );
  assert.ok(customCheckin);
  const editedCustom = await scheduler.update(
    context,
    customCheckin.scheduleId,
    customCheckin.version,
    { instruction: '按计划时区 Asia/Shanghai，只检查用户自定义的审批单。' },
  );

  // Restart goal-default-schedules and resume -> v1.1.0 upgrades to v1.2.0, custom edit is untouched.
  const restarted = createGoalDefaultSchedules({
    storage: f.storage,
    scheduler,
    conversations: f.conversations,
    goalsRoot: join(f.root, 'goals'),
    displayLanguage: () => locale,
  });
  t.after(() => restarted.close());
  await restarted.resume(context);

  const upgraded = await scheduler.get(context, checkin.scheduleId);
  assert.match(upgraded.instruction, /宿主会自动向主聊发简短提醒/);
  assert.doesNotMatch(upgraded.instruction, /尤其不能自行给用户建 human Task/);

  const preserved = await scheduler.get(context, customCheckin.scheduleId);
  assert.equal(preserved.instruction, editedCustom.instruction);
});

test('task tool schemas are concise English without duplicated top-level descriptions', () => {
  for (const name of ['tasks_create', 'tasks_edit', 'tasks_delete']) {
    const def = goalToolDefinitions.find((tool) => tool.name === name);
    assert.ok(def, `Missing definition for ${name}`);
    assert.equal(
      def.inputSchema.description,
      undefined,
      `${name} inputSchema must not duplicate top-level description`,
    );
    assert.doesNotMatch(
      def.description,
      /[\u4e00-\u9fff]/,
      `${name} description should be English`,
    );
    assert.doesNotMatch(
      JSON.stringify(def.inputSchema),
      /[\u4e00-\u9fff]/,
      `${name} inputSchema should be English`,
    );
  }
  const editDef = goalToolDefinitions.find((tool) => tool.name === 'tasks_edit');
  assert.match(
    editDef.inputSchema.properties.patch.properties.state.description,
    /verified completion of the deliverable/i,
  );
  const deleteDef = goalToolDefinitions.find((tool) => tool.name === 'tasks_delete');
  assert.match(deleteDef.description, /Confirm explicitly with the user before deleting/i);
});

test('tasks.delete atomically removes pending notice, notice record, and creation receipt and prevents ghost Main delivery', async (t) => {
  const f = await setup(t, 'zh-CN');
  const goalBgOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'delete-cleanup-goal-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-del-1', summary: 'event' },
  };
  const mainBgOrigin = {
    conversationId: f.main.conversationId,
    runId: 'delete-cleanup-main-run',
    trigger: { kind: 'event', sourceId: 'evt-del-2', summary: 'event' },
  };

  // Goal background human task crashes before append -> leaves pending notice + pending marker.
  f.setAppendMode('fail-before-append');
  const pendingGoalTask = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'del-goal-1',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: {
      worker: 'human',
      title: '即将删除的待办',
      description: '删除后不应再补发主聊通知',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(pendingGoalTask.isError, false);
  const goalTaskId = pendingGoalTask.output.taskId;
  assert.ok(
    await f.storage.transaction(context, (tx) => tx.get(HUMAN_TASK_NOTICES_COLLECTION, goalTaskId)),
  );
  assert.ok(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, goalTaskId),
    ),
  );

  // Main background human task persists a host creation receipt.
  const mainTask = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'del-main-1',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      worker: 'human',
      title: '主聊待删待办',
      description: '删除时同时清理创建回执',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(mainTask.isError, false);
  const mainTaskId = mainTask.output.taskId;
  assert.ok(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, mainTaskId),
    ),
  );

  // Delete both tasks via tasks_delete.
  const delGoal = await f.tools.invoke(context, {
    name: 'tasks_delete',
    callId: 'delete-goal-task',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: { taskId: goalTaskId, expectedRevision: 1 },
  });
  assert.equal(delGoal.isError, false);
  const delMain = await f.tools.invoke(context, {
    name: 'tasks_delete',
    callId: 'delete-main-task',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: { taskId: mainTaskId, expectedRevision: 1 },
  });
  assert.equal(delMain.isError, false);

  // All 3 sidecar collections must be atomically cleared for the deleted tasks.
  assert.equal(
    await f.storage.transaction(context, (tx) => tx.get(HUMAN_TASK_NOTICES_COLLECTION, goalTaskId)),
    null,
  );
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, goalTaskId),
    ),
    null,
  );
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, mainTaskId),
    ),
    null,
  );

  // Restart with normal delivery enabled and run resume -> ZERO ghost Main notices delivered.
  await f.close();
  const restarted = await openInstance(f.root, { locale: 'zh-CN' });
  t.after(() => restarted.close());
  await restarted.humanTaskNotices.resume(context);
  const snapshot = await restarted.conversations.snapshot(context);
  const mainMessages = snapshot.messages.filter((m) => m.conversationId === f.main.conversationId);
  assert.equal(mainMessages.length, 0);
  assert.equal(restarted.getAppendCalls(), 0);
});

test('startup resume prunes stale >7d delivered notices and terminal/unclaimed creation receipts while preserving pending, recent, active-output, and other-principal records', async (t) => {
  const f = await setup(t, 'zh-CN');
  const dayMs = 24 * 60 * 60 * 1000;
  let currentTimeMs = Date.parse('2026-12-10T00:00:00.000Z');
  const clock = () => new Date(currentTimeMs);

  // Reopen with controllable clock for humanTaskNotices & outputs.
  await f.close();
  const timed = await openInstance(f.root, { locale: 'zh-CN', now: clock });
  t.after(() => timed.close());

  const goalBgOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'ttl-goal-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-ttl-1', summary: 'event' },
  };
  const mainBgOrigin = {
    conversationId: f.main.conversationId,
    runId: 'ttl-main-run',
    trigger: { kind: 'event', sourceId: 'evt-ttl-2', summary: 'event' },
  };

  // 1. Create a delivered Goal notice at Day 0 (will be >7d old when we advance to Day 8).
  const oldDelivered = await timed.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'ttl-old-delivered',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: {
      worker: 'human',
      title: '八天前已送达的待办',
      description: '测试过期清理',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(oldDelivered.isError, false);
  assert.equal(oldDelivered.output.syncedToMain, true);

  // 2. Create a pending Goal notice at Day 0 that fails delivery so it stays pending across Day 8.
  timed.setAppendMode('fail-before-append');
  const oldPending = await timed.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'ttl-old-pending',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: {
      worker: 'human',
      title: '八天前仍未送达的待办',
      description: 'pending 绝不可被过期清理',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(oldPending.isError, false);
  assert.equal(oldPending.output.syncedToMain, undefined);

  // 3. Advance clock to Day 5 and create a recent delivered Goal notice (only 3d old on Day 8 -> must survive & support replay).
  timed.setAppendMode('normal');
  currentTimeMs += 5 * dayMs;
  const recentDeliveredInput = {
    worker: 'human',
    title: '三天前已送达的待办',
    description: '保留期内继续支持幂等回放',
    dueAt: null,
    checkAt: null,
  };
  const recentDelivered = await timed.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'ttl-recent-delivered',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: recentDeliveredInput,
  });
  assert.equal(recentDelivered.isError, false);
  assert.equal(recentDelivered.output.syncedToMain, true);

  // Seed another principal's >7d delivered notice to verify strict principal isolation during pruning.
  const otherPrincipalNoticeId = 'other-principal-old-notice';
  await timed.storage.transaction(context, (tx) =>
    tx.put(HUMAN_TASK_NOTICES_COLLECTION, {
      id: otherPrincipalNoticeId,
      expectedRevision: null,
      value: {
        taskId: otherPrincipalNoticeId,
        principalId: 'bob',
        conversationId: f.main.conversationId,
        messageKey: `task-created:${otherPrincipalNoticeId}`,
        sourceRef: `task-created:${otherPrincipalNoticeId}`,
        text: 'Bob old notice',
        status: 'delivered',
        createdAt: '2026-12-01T00:00:00.000Z',
        deliveredAt: '2026-12-01T00:00:00.000Z',
        messageId: 'm-bob-1',
      },
    }),
  );

  // Also seed Main creation receipts at Day 0 / Day 5 for outputs.resume() TTL pruning tests.
  const outputs = createUnifiedOutput({
    storage: timed.storage,
    conversations: {
      ...timed.conversations,
      async main(ctx) {
        const main = await timed.conversations.main(ctx);
        return { ...main, runtimeProfileId: 'test', runtimeModel: { id: 'mock-reviewer' } };
      },
    },
    scheduler: () => ({ clock: { schedule() {}, cancel() {} } }),
    now: clock,
    runtimes: {
      nativeInferenceModels: async () => [],
      complete: async () => JSON.stringify({ decision: 'suppress', reason: 'normal' }),
    },
  });
  t.after(() => outputs.close());
  const outputTool = createOutputToolService(outputs);

  // Receipt A: claimed and settled ('written') at Day 0 -> pruned on Day 8.
  const receiptTaskWritten = await timed.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'receipt-written',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      worker: 'human',
      title: '已发通知的主聊待办',
      description: '已终态',
      dueAt: null,
      checkAt: null,
    },
  });
  const writtenOut = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'out-written',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: receiptTaskWritten.output.taskId },
      content: {
        type: 'text',
        text: '已记待办「已发通知的主聊待办」',
        purpose: 'human_task_created',
      },
    },
  });
  assert.equal((await settledOutput(outputs, writtenOut.output.requestId)).status, 'written');

  // Backdate Receipt A's createdAt to Day 0 (8 days before Day 8).
  const day0Iso = new Date(Date.parse('2026-12-10T00:00:00.000Z')).toISOString();
  const day5Iso = new Date(Date.parse('2026-12-15T00:00:00.000Z')).toISOString();
  await timed.storage.transaction(context, async (tx) => {
    const row = await tx.get(
      HUMAN_TASK_CREATION_RECEIPTS_COLLECTION,
      receiptTaskWritten.output.taskId,
    );
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: row.id,
      expectedRevision: row.revision,
      value: { ...row.value, createdAt: day0Iso },
    });
    // Receipt B: unclaimed, >7d old -> pruned.
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: 'receipt-old-unclaimed',
      expectedRevision: null,
      value: {
        taskId: 'receipt-old-unclaimed',
        principalId: context.principalId,
        conversationId: f.main.conversationId,
        runId: mainBgOrigin.runId,
        createdAt: day0Iso,
      },
    });
    // Receipt C: claimed by a missing/pruned output request, >7d old -> pruned.
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: 'receipt-old-orphan',
      expectedRevision: null,
      value: {
        taskId: 'receipt-old-orphan',
        principalId: context.principalId,
        conversationId: f.main.conversationId,
        runId: mainBgOrigin.runId,
        createdAt: day0Iso,
        noticeRequestId: 'missing-output-req-id',
      },
    });
    // Receipt D: claimed by an ACTIVE/IN-FLIGHT ('deferred') output request, >7d old -> MUST BE PRESERVED!
    const activeReqId = 'active-deferred-output-req';
    await tx.put('output-requests', {
      id: activeReqId,
      expectedRevision: null,
      value: {
        requestId: activeReqId,
        version: 1,
        principalId: context.principalId,
        origin: mainBgOrigin,
        callId: 'active-call',
        input: {
          reason: 'update',
          itemRef: { type: 'task', id: 'receipt-old-active' },
          content: { type: 'text', text: 'In-flight notice', purpose: 'human_task_created' },
        },
        direct: false,
        evidenceVersion: 'ev',
        fingerprint: 'fp-active',
        createdAt: day0Iso,
        notifiedVersion: 0,
        status: 'deferred',
        reason: 'quiet_or_budget',
        nextReviewAt: new Date(Date.parse('2026-12-25T00:00:00.000Z')).toISOString(),
        deliveries: [],
      },
    });
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: 'receipt-old-active',
      expectedRevision: null,
      value: {
        taskId: 'receipt-old-active',
        principalId: context.principalId,
        conversationId: f.main.conversationId,
        runId: mainBgOrigin.runId,
        createdAt: day0Iso,
        noticeRequestId: activeReqId,
      },
    });
    // Receipt E: recent (Day 5, 3d old on Day 8) -> PRESERVED.
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: 'receipt-recent',
      expectedRevision: null,
      value: {
        taskId: 'receipt-recent',
        principalId: context.principalId,
        conversationId: f.main.conversationId,
        runId: mainBgOrigin.runId,
        createdAt: day5Iso,
      },
    });
    // Receipt F: stale (>7d old) but owned by another principal ('bob') -> PRESERVED.
    await tx.put(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, {
      id: 'receipt-other-principal',
      expectedRevision: null,
      value: {
        taskId: 'receipt-other-principal',
        principalId: 'bob',
        conversationId: f.main.conversationId,
        runId: mainBgOrigin.runId,
        createdAt: day0Iso,
      },
    });
  });

  // Advance clock to Day 8 (strictly >7d after Day 0, only 3d after Day 5).
  currentTimeMs = Date.parse('2026-12-18T00:00:01.000Z');

  // Keep oldPending failing on first resume to prove pending rows are NEVER pruned even when >7d old!
  timed.setAppendMode('fail-before-append');
  await timed.humanTaskNotices.resume(context);

  assert.equal(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_COLLECTION, oldDelivered.output.taskId),
    ),
    null,
    'delivered notice older than 7d should be pruned',
  );
  assert.equal(
    (
      await timed.storage.transaction(context, (tx) =>
        tx.get(HUMAN_TASK_NOTICES_COLLECTION, oldPending.output.taskId),
      )
    )?.value.status,
    'pending',
    'pending notice older than 7d must NEVER be pruned',
  );
  assert.equal(
    (
      await timed.storage.transaction(context, (tx) =>
        tx.get(HUMAN_TASK_NOTICES_COLLECTION, recentDelivered.output.taskId),
      )
    )?.value.status,
    'delivered',
    'recent delivered notice within 7d must be preserved',
  );
  assert.ok(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_COLLECTION, otherPrincipalNoticeId),
    ),
    'other principal delivered notice must not be pruned',
  );

  // Recent delivered notice still supports idempotent tool replay without duplicating!
  const callsBeforeReplay = timed.getAppendCalls();
  timed.setAppendMode('normal');
  const recentReplay = await timed.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'ttl-recent-delivered',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: recentDeliveredInput,
  });
  assert.equal(recentReplay.isError, false);
  assert.equal(recentReplay.output.taskId, recentDelivered.output.taskId);
  assert.equal(recentReplay.output.syncedToMain, true);
  assert.equal(timed.getAppendCalls(), callsBeforeReplay);

  // Next resume with normal delivery delivers the >7d pending notice and retains it with fresh deliveredAt.
  await timed.humanTaskNotices.resume(context);
  assert.equal(
    (
      await timed.storage.transaction(context, (tx) =>
        tx.get(HUMAN_TASK_NOTICES_COLLECTION, oldPending.output.taskId),
      )
    )?.value.status,
    'delivered',
  );

  // Run outputs.resume(context) on Day 8 -> prunes stale unclaimed/terminal/orphan receipts only.
  await outputs.resume(context);
  assert.equal(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, receiptTaskWritten.output.taskId),
    ),
    null,
    'terminal written creation receipt >7d should be pruned',
  );
  assert.equal(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, 'receipt-old-unclaimed'),
    ),
    null,
    'unclaimed creation receipt >7d should be pruned',
  );
  assert.equal(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, 'receipt-old-orphan'),
    ),
    null,
    'orphan creation receipt >7d should be pruned',
  );
  assert.ok(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, 'receipt-old-active'),
    ),
    'creation receipt linked to an active/in-flight output request must NOT be pruned',
  );
  assert.ok(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, 'receipt-recent'),
    ),
    'recent creation receipt within 7d must be preserved',
  );
  assert.ok(
    await timed.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, 'receipt-other-principal'),
    ),
    'other principal creation receipt must not be pruned',
  );
});

test('deleteTask while notice delivery is paused after reading pending notice aborts append atomically with zero Main messages', async (t) => {
  const f = await setup(t, 'zh-CN');
  const goalBgOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'race-goal-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-race-1', summary: 'event' },
  };

  // Sub-case 1: Pending notice already persisted; deliver() reads it inside prepare(tx) and pauses right before append.
  f.setAppendMode('fail-before-append');
  const created1 = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'race-1',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: {
      worker: 'human',
      title: '投递中途被删的待办A',
      description: '验证删除与追加的原子互斥',
      dueAt: null,
      checkAt: null,
    },
  });
  assert.equal(created1.isError, false);
  const taskId1 = created1.output.taskId;

  f.setAppendMode('normal');
  let markPaused1;
  const paused1 = new Promise((resolve) => {
    markPaused1 = resolve;
  });
  let release1;
  const gate1 = new Promise((resolve) => {
    release1 = resolve;
  });
  f.setBeforeAppendAttempt(async (pausedTaskId) => {
    markPaused1(pausedTaskId);
    await gate1;
  });

  // Start delivery and wait until it has ALREADY read the pending notice inside the delivery tx.
  const deliveryPromise1 = f.humanTaskNotices.deliver(context, taskId1);
  assert.equal(await paused1, taskId1);

  // Commit task deletion while delivery is paused right before append (taskOwner already resolved,
  // matching desktop UI or an agent delete that has entered tasks.delete on the planning stream).
  const deleted1 = await f.tools.invoke(context, {
    name: 'tasks_delete',
    callId: 'race-del-1',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    taskOwner: { goalId: f.goal.goalId },
    input: { taskId: taskId1, expectedRevision: 1 },
  });
  assert.equal(deleted1.isError, false);

  // Resume delivery: single-tx revision check must abort append and settle to 'skipped'.
  release1();
  assert.equal(await deliveryPromise1, 'skipped');

  assert.equal(await f.storage.tasks.get(context.scope, taskId1), null);
  assert.equal(
    await f.conversations.findExternalMessage(
      context,
      f.main.conversationId,
      `task-created:${taskId1}`,
    ),
    null,
  );
  assert.equal(
    (await f.conversations.snapshot(context)).messages.filter(
      (m) => m.conversationId === f.main.conversationId,
    ).length,
    0,
  );
  assert.equal(
    (
      await f.storage.transaction(context, (tx) =>
        tx.list(HUMAN_TASK_NOTICES_COLLECTION, { limit: 10 }),
      )
    ).items.length,
    0,
  );
  assert.equal(
    (
      await f.storage.transaction(context, (tx) =>
        tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
      )
    ).items.length,
    0,
  );

  // Sub-case 2: Delete commits while createTask's initial delivery is paused before append.
  let markPaused2;
  const paused2 = new Promise((resolve) => {
    markPaused2 = resolve;
  });
  let release2;
  const gate2 = new Promise((resolve) => {
    release2 = resolve;
  });
  f.setBeforeAppendAttempt(async (pausedTaskId) => {
    markPaused2(pausedTaskId);
    await gate2;
  });

  const createPromise2 = f.humanTaskNotices.createTask(context, {
    owner: { goalId: f.goal.goalId },
    worker: 'human',
    title: '创建后立刻被删的待办B',
    description: '验证 createTask 路径的删除互斥',
    dueAt: null,
    checkAt: null,
    origin: goalBgOrigin,
    operationId: 'race-direct-2',
  });
  const taskId2 = await paused2;
  const deleted2 = await f.storage.tasks.delete(
    context.scope,
    { taskId: taskId2, expectedRevision: 1 },
    context.principalId,
  );
  assert.equal(deleted2.status, 'deleted');
  release2();

  const created2 = await createPromise2;
  assert.equal(created2.status, 'created');
  assert.equal(created2.mainNotice, 'skipped');

  // Same race via Agent Tool (tasks_create): skipped delivery must NOT attach goals_notify fallback note.
  let markPaused2b;
  const paused2b = new Promise((resolve) => {
    markPaused2b = resolve;
  });
  let release2b;
  const gate2b = new Promise((resolve) => {
    release2b = resolve;
  });
  f.setBeforeAppendAttempt(async (pausedTaskId) => {
    markPaused2b(pausedTaskId);
    await gate2b;
  });
  const toolCreatePromise2b = f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'race-tool-2b',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    taskOwner: { goalId: f.goal.goalId },
    input: {
      worker: 'human',
      title: '工具创建后立刻被删的待办B2',
      description: '验证 skipped 不误报 sync_failed',
      dueAt: null,
      checkAt: null,
    },
  });
  const taskId2b = await paused2b;
  const deleted2b = await f.storage.tasks.delete(
    context.scope,
    { taskId: taskId2b, expectedRevision: 1 },
    context.principalId,
  );
  assert.equal(deleted2b.status, 'deleted');
  release2b();
  const toolCreated2b = await toolCreatePromise2b;
  assert.equal(toolCreated2b.isError, false);
  assert.equal(toolCreated2b.output.syncedToMain, undefined);
  assert.equal(toolCreated2b.output.note, undefined);
  assert.equal(
    await f.conversations.findExternalMessage(
      context,
      f.main.conversationId,
      `task-created:${taskId2}`,
    ),
    null,
  );
  assert.equal(
    (await f.conversations.snapshot(context)).messages.filter(
      (m) => m.conversationId === f.main.conversationId,
    ).length,
    0,
  );
  assert.equal(
    (
      await f.storage.transaction(context, (tx) =>
        tx.list(HUMAN_TASK_NOTICES_COLLECTION, { limit: 10 }),
      )
    ).items.length,
    0,
  );
  assert.equal(
    (
      await f.storage.transaction(context, (tx) =>
        tx.list(HUMAN_TASK_NOTICES_PENDING_COLLECTION, { limit: 10 }),
      )
    ).items.length,
    0,
  );

  // Sub-case 3: Reverse order — delivery commits before deleteTask, then deleteTask cleans up cleanly.
  f.setBeforeAppendAttempt(undefined);
  const created3 = await f.humanTaskNotices.createTask(context, {
    owner: { goalId: f.goal.goalId },
    worker: 'human',
    title: '先送达后删除的待办C',
    description: '反向顺序回归',
    dueAt: null,
    checkAt: null,
    origin: goalBgOrigin,
    operationId: 'race-direct-3',
  });
  assert.equal(created3.status, 'created');
  assert.equal(created3.mainNotice, 'synced');
  const taskId3 = created3.task.taskId;
  assert.ok(
    await f.conversations.findExternalMessage(
      context,
      f.main.conversationId,
      `task-created:${taskId3}`,
    ),
  );

  const deleted3 = await f.tools.invoke(context, {
    name: 'tasks_delete',
    callId: 'race-del-3',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: { taskId: taskId3, expectedRevision: 1 },
  });
  assert.equal(deleted3.isError, false);
  assert.equal(
    await f.storage.transaction(context, (tx) => tx.get(HUMAN_TASK_NOTICES_COLLECTION, taskId3)),
    null,
  );
  assert.equal(await f.humanTaskNotices.deliver(context, taskId3), 'skipped');
  assert.equal(
    (await f.conversations.snapshot(context)).messages.filter(
      (m) => m.conversationId === f.main.conversationId,
    ).length,
    1,
  );
});

test('host createTask orchestration works directly without Agent Tools for Goal background, Main background, and foreground callers', async (t) => {
  const f = await setup(t, 'zh-CN');
  const goalBgOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'host-goal-bg-run',
    goalSession: true,
    trigger: { kind: 'schedule', sourceId: 'sched-1', summary: 'checkin' },
  };
  const goalHumanOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'host-goal-human-run',
    goalSession: true,
    trigger: { kind: 'human', sourceId: 'msg-1', summary: 'user' },
  };
  const mainBgOrigin = {
    conversationId: f.main.conversationId,
    runId: 'host-main-bg-run',
    trigger: { kind: 'event', sourceId: 'evt-main-1', summary: 'event' },
  };

  // 1. Direct host Goal background human task creation syncs one Main notice without goal-tool-service.
  const goalBg = await f.humanTaskNotices.createTask(context, {
    owner: { goalId: f.goal.goalId },
    worker: 'human',
    title: '宿主直调建项',
    description: '请查看 [工单](https://ticket.example.com/42)。',
    dueAt: { date: '2026-12-28', time: '14:00', timezone: 'Asia/Shanghai' },
    checkAt: null,
    origin: goalBgOrigin,
    operationId: 'host-op-goal-bg',
  });
  assert.equal(goalBg.status, 'created');
  assert.equal(goalBg.mainNotice, 'synced');
  const mainAfterGoal = (await f.conversations.snapshot(context)).messages.filter(
    (m) => m.conversationId === f.main.conversationId,
  );
  assert.equal(mainAfterGoal.length, 1);
  assert.equal(mainAfterGoal[0].sourceRef, `task-created:${goalBg.task.taskId}`);
  assert.equal(
    mainAfterGoal[0].text,
    '已记待办「宿主直调建项」（版本发布跟进 · 截止 12-28 14:00 · [去处理](https://ticket.example.com/42)）',
  );

  // 2. Direct host Main background human task creation persists a host creation receipt verified by OutputService.
  const mainBg = await f.humanTaskNotices.createTask(context, {
    owner: { conversationId: f.main.conversationId },
    worker: 'human',
    title: '宿主主聊后台待办',
    description: '需要确认财务审批。',
    dueAt: null,
    checkAt: null,
    origin: mainBgOrigin,
    operationId: 'host-op-main-bg',
  });
  assert.equal(mainBg.status, 'created');
  assert.equal(mainBg.mainNotice, 'main_background_pending');
  const receiptRow = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, mainBg.task.taskId),
  );
  assert.equal(receiptRow?.value.runId, mainBgOrigin.runId);
  assert.equal(receiptRow?.value.conversationId, f.main.conversationId);

  const outputs = createUnifiedOutput({
    storage: f.storage,
    conversations: {
      ...f.conversations,
      async main(ctx) {
        const main = await f.conversations.main(ctx);
        return { ...main, runtimeProfileId: 'test', runtimeModel: { id: 'mock-reviewer' } };
      },
    },
    scheduler: () => ({ clock: { schedule() {}, cancel() {} } }),
    runtimes: {
      nativeInferenceModels: async () => [],
      complete: async () => JSON.stringify({ decision: 'suppress', reason: 'policy' }),
    },
  });
  t.after(() => outputs.close());
  const outputTool = createOutputToolService(outputs);
  const noticed = await outputTool.invoke(context, {
    name: 'request_output',
    callId: 'host-main-bg-out',
    runId: mainBgOrigin.runId,
    origin: mainBgOrigin,
    input: {
      reason: 'update',
      itemRef: { type: 'task', id: mainBg.task.taskId },
      content: {
        type: 'text',
        text: '已记待办「宿主主聊后台待办」',
        purpose: 'human_task_created',
      },
    },
  });
  assert.equal(noticed.isError, false);
  const settled = await settledOutput(outputs, noticed.output.requestId);
  assert.equal(settled.status, 'written');
  assert.equal(settled.reason, 'human_task_created');

  // 3. Goal foreground and userTaskAction creations produce no automatic Main notice or creation receipt.
  const goalFg = await f.humanTaskNotices.createTask(context, {
    owner: { goalId: f.goal.goalId },
    worker: 'human',
    title: '用户主动触发的Goal待办',
    description: '前台会话直接回复，不重复转发主聊',
    dueAt: null,
    checkAt: null,
    origin: goalHumanOrigin,
    operationId: 'host-op-goal-fg',
  });
  assert.equal(goalFg.status, 'created');
  assert.equal(goalFg.mainNotice, undefined);
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_COLLECTION, goalFg.task.taskId),
    ),
    null,
  );

  const manualUi = await f.humanTaskNotices.createTask(context, {
    owner: { conversationId: f.main.conversationId },
    worker: 'human',
    title: '桌面手动创建的待办',
    description: '不产生自动通知或创建回执',
    dueAt: null,
    checkAt: null,
    origin: mainBgOrigin,
    userTaskAction: true,
  });
  assert.equal(manualUi.status, 'created');
  assert.equal(manualUi.mainNotice, undefined);
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, manualUi.task.taskId),
    ),
    null,
  );
});

test('non-human task deletes and sidecar-less human task deletes/updates do not bump main stream write generation', async (t) => {
  const f = await setup(t, 'zh-CN');
  const mainHumanOrigin = {
    conversationId: f.main.conversationId,
    runId: 'main-fg-stream-run',
    trigger: { kind: 'human', messageId: 'm-stream-1' },
  };

  // Create conversation-owned agent task and foreground human tasks (zero sidecars written).
  const agentTask = await f.humanTaskNotices.createTask(context, {
    owner: { conversationId: f.main.conversationId },
    worker: 'agent',
    title: '主聊 Agent 待办',
    description: '删除时不应碰 main 流',
    dueAt: null,
    checkAt: null,
    origin: mainHumanOrigin,
    operationId: 'stream-agent-1',
  });
  assert.equal(agentTask.status, 'created');

  const fgHumanToDelete = await f.humanTaskNotices.createTask(context, {
    owner: { conversationId: f.main.conversationId },
    worker: 'human',
    title: '主聊前台待删待办',
    description: '前台对话不写创建回执',
    dueAt: null,
    checkAt: null,
    origin: mainHumanOrigin,
    operationId: 'stream-fg-human-del',
  });
  assert.equal(fgHumanToDelete.status, 'created');
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_CREATION_RECEIPTS_COLLECTION, fgHumanToDelete.task.taskId),
    ),
    null,
  );

  const fgHumanToComplete = await f.humanTaskNotices.createTask(context, {
    owner: { conversationId: f.main.conversationId },
    worker: 'human',
    title: '主聊前台待完成待办',
    description: '无 pending 通知时不碰 main 流',
    dueAt: null,
    checkAt: null,
    origin: mainHumanOrigin,
    operationId: 'stream-fg-human-done',
  });
  assert.equal(fgHumanToComplete.status, 'created');

  // Open a main-stream transaction that captures the main stream write version via tx.list(),
  // pause it, run all 3 planning mutations concurrently, then commit a write on main.
  // Any stray main-stream record.delete would bump main's write generation and cause revision_conflict.
  let markInTx;
  const inTx = new Promise((resolve) => {
    markInTx = resolve;
  });
  let releaseTx;
  const gateTx = new Promise((resolve) => {
    releaseTx = resolve;
  });

  const mainTxPromise = f.storage.transaction(context, async (tx) => {
    await tx.list('main-stream-occ-probe', { limit: 1 });
    markInTx();
    await gateTx;
    await tx.put('main-stream-occ-probe', {
      id: 'probe-1',
      expectedRevision: null,
      value: { ok: true },
    });
    return 'committed';
  });

  await inTx;

  const delAgent = await f.storage.tasks.delete(
    context.scope,
    { taskId: agentTask.task.taskId, expectedRevision: 1 },
    context.principalId,
  );
  assert.equal(delAgent.status, 'deleted');

  const delFgHuman = await f.storage.tasks.delete(
    context.scope,
    { taskId: fgHumanToDelete.task.taskId, expectedRevision: 1 },
    context.principalId,
  );
  assert.equal(delFgHuman.status, 'deleted');

  const doneFgHuman = await f.storage.tasks.update(
    context.scope,
    {
      taskId: fgHumanToComplete.task.taskId,
      expectedRevision: 1,
      patch: { state: 'done' },
    },
    context.principalId,
  );
  assert.equal(doneFgHuman.status, 'updated');

  releaseTx();
  assert.equal(await mainTxPromise, 'committed');
});

test('tasks.update to done, closed, or worker=agent cancels undelivered pending notices while preserving delivered notices', async (t) => {
  const f = await setup(t, 'zh-CN');
  const goalBgOrigin = {
    conversationId: f.goalConversation.conversationId,
    runId: 'cancel-pending-run',
    goalSession: true,
    trigger: { kind: 'event', sourceId: 'evt-cancel-1', summary: 'event' },
  };

  // Create 3 Goal background human tasks while delivery fails before append (all 3 remain pending).
  f.setAppendMode('fail-before-append');
  const makePending = async (callId, title) => {
    const res = await f.tools.invoke(context, {
      name: 'tasks_create',
      callId,
      runId: goalBgOrigin.runId,
      origin: goalBgOrigin,
      input: { worker: 'human', title, description: 'pending', dueAt: null, checkAt: null },
    });
    assert.equal(res.isError, false);
    assert.equal(res.output.syncedToMain, undefined);
    return res.output.taskId;
  };
  const doneTaskId = await makePending('cancel-done', '未送达前就完成的待办');
  const closedTaskId = await makePending('cancel-closed', '未送达前就关闭的待办');
  const agentTaskId = await makePending('cancel-agent', '未送达前改派给Agent的待办');

  // Transition each task before delivery occurs.
  for (const [taskId, patch] of [
    [doneTaskId, { state: 'done' }],
    [closedTaskId, { state: 'closed' }],
    [agentTaskId, { worker: 'agent' }],
  ]) {
    const updated = await f.storage.tasks.update(
      context.scope,
      { taskId, expectedRevision: 1, patch },
      context.principalId,
    );
    assert.equal(updated.status, 'updated');
    assert.equal(
      await f.storage.transaction(context, (tx) => tx.get(HUMAN_TASK_NOTICES_COLLECTION, taskId)),
      null,
    );
    assert.equal(
      await f.storage.transaction(context, (tx) =>
        tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, taskId),
      ),
      null,
    );
  }

  // Re-enable delivery: resume() and direct deliver() must skip cleanly with 0 stale Main messages.
  f.setAppendMode('normal');
  await f.humanTaskNotices.resume(context);
  for (const taskId of [doneTaskId, closedTaskId, agentTaskId]) {
    assert.equal(await f.humanTaskNotices.deliver(context, taskId), 'skipped');
  }
  assert.equal(
    (await f.conversations.snapshot(context)).messages.filter(
      (m) => m.conversationId === f.main.conversationId,
    ).length,
    0,
  );

  // Orphan pending marker without a notice row is cleaned up on deliver() for the owning principal only.
  await f.storage.transaction(context, async (tx) => {
    await tx.put(HUMAN_TASK_NOTICES_PENDING_COLLECTION, {
      id: 'orphan-own',
      expectedRevision: null,
      value: {
        taskId: 'orphan-own',
        principalId: context.principalId,
        createdAt: new Date().toISOString(),
      },
    });
    await tx.put(HUMAN_TASK_NOTICES_PENDING_COLLECTION, {
      id: 'orphan-other',
      expectedRevision: null,
      value: { taskId: 'orphan-other', principalId: 'bob', createdAt: new Date().toISOString() },
    });
  });
  assert.equal(await f.humanTaskNotices.deliver(context, 'orphan-own'), 'skipped');
  assert.equal(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, 'orphan-own'),
    ),
    null,
  );
  assert.equal(await f.humanTaskNotices.deliver(context, 'orphan-other'), 'skipped');
  assert.ok(
    await f.storage.transaction(context, (tx) =>
      tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, 'orphan-other'),
    ),
  );

  // Already-delivered notices must NOT be deleted when task later becomes done or worker=agent (replay preserved).
  const deliveredInput = {
    worker: 'human',
    title: '已送达后再完成的待办',
    description: '回执保留',
    dueAt: null,
    checkAt: null,
  };
  const delivered = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'delivered-then-done',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: deliveredInput,
  });
  assert.equal(delivered.isError, false);
  assert.equal(delivered.output.syncedToMain, true);
  const deliveredTaskId = delivered.output.taskId;

  const markDone = await f.storage.tasks.update(
    context.scope,
    { taskId: deliveredTaskId, expectedRevision: 1, patch: { state: 'done' } },
    context.principalId,
  );
  assert.equal(markDone.status, 'updated');
  const preservedNotice = await f.storage.transaction(context, (tx) =>
    tx.get(HUMAN_TASK_NOTICES_COLLECTION, deliveredTaskId),
  );
  assert.equal(preservedNotice?.value.status, 'delivered');

  const callsBeforeReplay = f.getAppendCalls();
  assert.equal(await f.humanTaskNotices.deliver(context, deliveredTaskId), 'delivered');
  const replayed = await f.tools.invoke(context, {
    name: 'tasks_create',
    callId: 'delivered-then-done',
    runId: goalBgOrigin.runId,
    origin: goalBgOrigin,
    input: deliveredInput,
  });
  assert.equal(replayed.isError, false);
  assert.equal(replayed.output.taskId, deliveredTaskId);
  assert.equal(replayed.output.syncedToMain, true);
  assert.equal(f.getAppendCalls(), callsBeforeReplay);
});
