import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRuntimeConversationService } from '../../packages/conversations/dist/index.js';
import { advanceGoal } from '../../packages/goals/dist/index.js';
import {
  builtinOutputDeclarations,
  createOutputService,
  notifyGoal,
} from '../../packages/notifications/dist/index.js';
import { createClock } from '../../packages/scheduler/dist/clock.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const baseContext = {
  scope: { tenantId: 'control-plane', accountId: 'alice', agentId: 'default' },
  principalId: 'alice',
  requestId: 'req-1',
  traceId: 'trace-1',
};

async function eventually(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error('Timed out waiting for condition');
}

test(
  'OutputService timer reviews do not hold SchedulerClock slots, schedule fairly across principals, and recover due reviews on restart without duplication',
  { timeout: 10_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-output-clock-'));
    const storage = await openSqliteStorage({ dataRoot: dir });
    let nowMs = +new Date(2026, 11, 21, 2, 0, 0); // 02:00 local quiet hours -> deferred to 08:00 local
    const clock = createClock(() => nowMs);
    clock.start();

    const alice = {
      scope: { tenantId: 't', accountId: 'acc', agentId: 'pa' },
      principalId: 'alice',
      requestId: 'r',
      traceId: 't',
    };
    const bob = {
      scope: { tenantId: 't', accountId: 'acc', agentId: 'pa' },
      principalId: 'bob',
      requestId: 'r',
      traceId: 't',
    };

    let messageSeq = 0;
    let holdReviews = true;
    const reviewStartedOrder = [];
    const activeReviewGates = [];
    const writtenDeliveries = [];

    const makeOutputService = () => {
      const service = createOutputService({
        storage,
        now: () => new Date(nowMs),
        messages: async () =>
          messageSeq === 0
            ? []
            : [
                {
                  messageId: `m-${messageSeq}`,
                  role: 'user',
                  text: 'updated context',
                  createdAt: new Date(nowMs).toISOString(),
                },
              ],
        resolve: async () => ({ direct: false, valid: true, evidence: { v: 1 } }),
        review: async (ctx) => {
          reviewStartedOrder.push(ctx.principalId);
          if (holdReviews) {
            const gate = Promise.withResolvers();
            activeReviewGates.push(gate);
            await gate.promise;
          }
          return { decision: 'now', reason: 'important' };
        },
        feedback: async () => {},
        describe: async () => ({ title: 'Main' }),
        changed: async () => {},
        schedule: (ctx, key, at, cb) =>
          clock.clock.schedule(ctx, key, Date.parse(at), async () => {
            void cb().catch(() => {});
          }),
        cancel: (ctx, key) => clock.clock.cancel(ctx, key),
        onError: () => {},
      });
      for (const declaration of builtinOutputDeclarations) {
        service.register({
          declaration,
          authorize: async () => declaration.channelId === 'conversation',
          deliver: async (ctx, _input, call) => {
            writtenDeliveries.push(`${ctx.principalId}:${call.deliveryId}`);
            return { state: 'written', messageId: 'msg-' + call.deliveryId };
          },
        });
      }
      return service;
    };

    let service = makeOutputService();
    t.after(async () => {
      holdReviews = false;
      for (const g of activeReviewGates) g.resolve();
      await service.close();
      await clock.close();
      await storage.close();
      await rm(dir, { recursive: true, force: true });
    });

    // Configure quiet hours 00:00 -> 08:00 for both alice and bob so initial review defers to 08:00.
    for (const principal of [alice, bob]) {
      await service.settings(principal, {
        quietStart: 0,
        quietStartMinute: 0,
        quietEnd: 8,
        quietEndMinute: 0,
        cooldownMinutes: 0,
      });
    }

    // Submit 8 background outputs for alice and 2 for bob during quiet hours: initial review runs & defers to 08:00.
    holdReviews = false;
    const submittedIds = [];
    for (let i = 0; i < 8; i++) {
      const res = await service.request(
        alice,
        {
          content: { type: 'text', text: `Alice update ${i}` },
          itemRef: { type: 'task', id: `a-${i}` },
        },
        {
          origin: {
            conversationId: 'main-a',
            runId: `ra-${i}`,
            trigger: { kind: 'event', sourceId: `ea-${i}`, summary: 'ev' },
          },
          callId: `ca-${i}`,
        },
      );
      submittedIds.push({ ctx: alice, id: res.requestId });
    }
    for (let i = 0; i < 2; i++) {
      const res = await service.request(
        bob,
        {
          content: { type: 'text', text: `Bob update ${i}` },
          itemRef: { type: 'task', id: `b-${i}` },
        },
        {
          origin: {
            conversationId: 'main-b',
            runId: `rb-${i}`,
            trigger: { kind: 'event', sourceId: `eb-${i}`, summary: 'ev' },
          },
          callId: `cb-${i}`,
        },
      );
      submittedIds.push({ ctx: bob, id: res.requestId });
    }
    await eventually(() => service.isIdle());
    assert.equal(writtenDeliveries.length, 0, 'all 10 items should be deferred during quiet hours');

    // Bump messageVersion so the 08:00 timer wakeup triggers re-evaluation (`evaluate`), and block inside `review()`.
    messageSeq = 1;
    reviewStartedOrder.length = 0;
    holdReviews = true;
    // Schedule an unrelated user reminder at 08:00:01 local on the SAME 8-slot SchedulerClock.
    let reminderFired = false;
    const target8am = +new Date(2026, 11, 21, 8, 0, 0);
    clock.clock.schedule(alice, 'unrelated-user-reminder', target8am + 1000, async () => {
      reminderFired = true;
    });

    // Advance time past 08:00:01 local and drain due callbacks on the clock.
    nowMs = target8am + 2000;
    await clock.drain();

    // Even though 10 output timer callbacks fired on the 8-slot clock while review/slots are held,
    // clock.drain() returned immediately and the unrelated user reminder fired without starvation!
    assert.equal(reminderFired, true);
    await eventually(() => activeReviewGates.length === 2);

    // Close active service and verify unstarted slot waiters stay `deferred` across close(),
    // then verify restart recovery + per-principal round-robin fairness on backgroundSlot.
    await service.close();
    for (const g of activeReviewGates.splice(0)) g.resolve();

    service = makeOutputService();
    let deferredBeforeResume = 0;
    let acceptedBeforeResume = 0;
    for (const { ctx, id } of submittedIds) {
      const stateBeforeResume = await service.get(ctx, id);
      if (stateBeforeResume.status === 'deferred') deferredBeforeResume++;
      if (stateBeforeResume.status === 'accepted') acceptedBeforeResume++;
    }
    assert.equal(
      deferredBeforeResume,
      8,
      'queued backgroundSlot waiters must not mutate deferred status during close()',
    );
    assert.equal(acceptedBeforeResume, 2);

    reviewStartedOrder.length = 0;
    holdReviews = true;
    await Promise.all([service.resume(alice), service.resume(bob)]);
    await eventually(() => activeReviewGates.length === 2);

    holdReviews = false;
    for (const g of activeReviewGates.splice(0)) g.resolve();
    await eventually(() => service.isIdle());

    // Bob had 2 items; despite Alice queueing 8 items first, Bob's first item must not wait until index >= 8.
    const firstBobIdx = reviewStartedOrder.indexOf('bob');
    assert.ok(
      firstBobIdx >= 0 && firstBobIdx <= 3,
      `expected bob to be scheduled fairly, got order: ${reviewStartedOrder.join(',')}`,
    );

    for (const { ctx, id } of submittedIds) {
      const finalState = await service.get(ctx, id);
      assert.equal(finalState.status, 'written');
    }
    assert.equal(
      writtenDeliveries.length,
      10,
      'each of the 10 outputs must be delivered once without duplicates',
    );
    assert.equal(new Set(writtenDeliveries).size, 10);
  },
);

test(
  'ConversationsService isolates fresh background runs onto a dedicated lane without hijacking ChatSnapshot, approvals, interrupts, or memory context while keeping reuse serialized',
  { timeout: 15_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-conv-fresh-lane-'));
    const storage = await openSqliteStorage({ dataRoot: dir });
    const freshStarted = Promise.withResolvers();
    const releaseFresh = Promise.withResolvers();
    let holdHumanCancel = false;
    const humanCancelStarted = Promise.withResolvers();
    const humanCancelInterrupted = Promise.withResolvers();
    let holdReuseBg = false;
    const reuseBgStarted = Promise.withResolvers();
    const releaseReuseBg = Promise.withResolvers();
    let disconnectMainAndFresh = false;
    let humanNeedsApproval = false;
    const humanApprovalGate = Promise.withResolvers();
    const approvedRefs = [];
    const sendCalls = [];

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
      async createSession() {
        return {
          runtimeSessionId: randomUUID(),
          nativeSessionId: randomUUID(),
          kind: 'codex',
          state: 'ready',
        };
      },
      async closeSession() {},
      async send(input) {
        sendCalls.push({
          runId: input.runId,
          fresh: Boolean(input.context.freshBackground),
          triggerKind: input.context.runTrigger?.kind ?? 'human',
          instruction: input.context.instruction,
        });
        return {
          runId: input.runId,
          attemptId: input.attemptId,
          nativeRunId: 'nat-' + input.runId,
          nativeSessionId: input.runtimeSessionId,
        };
      },
      async *observe(handle) {
        const call = sendCalls.find((c) => c.runId === handle.runId);
        yield { type: 'started', nativeRunId: handle.nativeRunId, sequence: 1 };
        if (disconnectMainAndFresh) {
          throw new Error('simulated transport drop');
        }
        if (call?.fresh) {
          freshStarted.resolve();
          await releaseFresh.promise;
          yield {
            type: 'context_compacted',
            nativeRunId: handle.nativeRunId,
            sequence: 2,
          };
          yield {
            type: 'terminal',
            state: 'succeeded',
            nativeRunId: handle.nativeRunId,
            sequence: 3,
          };
          return;
        }
        if (holdHumanCancel && call?.instruction?.includes('Interruptible human turn')) {
          holdHumanCancel = false;
          humanCancelStarted.resolve();
          await humanCancelInterrupted.promise;
          yield {
            type: 'terminal',
            state: 'cancelled',
            nativeRunId: handle.nativeRunId,
            sequence: 2,
          };
          return;
        }
        if (holdReuseBg && call?.instruction?.includes('Reuse background task')) {
          holdReuseBg = false;
          reuseBgStarted.resolve();
          await releaseReuseBg.promise;
        }
        if (humanNeedsApproval && call?.triggerKind === 'human') {
          humanNeedsApproval = false;
          yield {
            type: 'approval_required',
            nativeRunId: handle.nativeRunId,
            sequence: 2,
            approvalRef: 'human-ap-1',
            request: {
              id: 'human-ap-1',
              kind: 'command',
              title: 'Approve command',
            },
          };
          await humanApprovalGate.promise;
          yield {
            type: 'approval_resolved',
            nativeRunId: handle.nativeRunId,
            sequence: 3,
            approvalRef: 'human-ap-1',
            decision: 'allow',
          };
        }
        yield {
          type: 'text',
          nativeRunId: handle.nativeRunId,
          sequence: 2,
          itemId: 'item-' + handle.runId,
          mode: 'append',
          text: 'Interactive reply',
        };
        yield {
          type: 'terminal',
          state: 'succeeded',
          nativeRunId: handle.nativeRunId,
          sequence: 3,
        };
      },
      async interrupt(handle) {
        if (handle.nativeRunId.startsWith('nat-')) humanCancelInterrupted.resolve();
        return { status: 'accepted' };
      },
      async respondApproval(_handle, approvalId, decision) {
        approvedRefs.push({ approvalId, decision });
        humanApprovalGate.resolve();
      },
      async reconcile(handle) {
        if (disconnectMainAndFresh) return { state: 'unknown_outcome' };
        const call = sendCalls.find((c) => c.runId === handle.runId);
        if (call?.fresh) return { state: 'unknown_outcome' };
        return { state: 'cancelled' };
      },
    };

    const bundle = createRuntimeConversationService({
      storage,
      runtimeProfileId: 'codex',
      pollIntervalMs: 25,
      runtimes: {
        list: () => [{ profileId: 'codex', kind: 'codex', hostId: 'local' }],
        acquire: async () => adapter,
      },
    });

    t.after(async () => {
      releaseFresh.resolve();
      humanCancelInterrupted.resolve();
      releaseReuseBg.resolve();
      humanApprovalGate.resolve();
      await bundle.close();
      await storage.close();
      await rm(dir, { recursive: true, force: true });
    });

    const main = await bundle.conversations.main(baseContext);
    const findTurn = async (conversationId, turnId) => {
      const snap = await bundle.conversations.snapshot(baseContext, conversationId);
      return snap.turns.find((turn) => turn.turnId === turnId);
    };

    // 1. Start a long-running `fresh` background task on Main Chat.
    const bgReceipt = await bundle.conversations.enqueueBackground(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'fresh-bg-1',
      text: 'Long background inspection',
      displayText: '',
      trigger: { kind: 'platform', sourceId: 'sched-1', summary: 'Scheduled inspection' },
      policy: { sessionPolicy: 'fresh' },
    });
    await freshStarted.promise;
    assert.equal(sendCalls.length, 1);
    assert.equal(sendCalls[0].fresh, true);

    // While ONLY the isolated `fresh` background turn is running, ChatSnapshot.status on Main must stay 'idle'.
    const idleDuringFreshSnap = await bundle.chat.get(baseContext, main.conversationId);
    assert.equal(idleDuringFreshSnap.status, 'idle');

    // Seed Main's persisted `conversation-memory-context` window and verify the concurrent `fresh` run
    // (which emits `context_compacted` + `succeeded`) never deletes or overwrites Main's memory window.
    await storage.transaction(baseContext, async (tx) => {
      await tx.put('conversation-memory-context', {
        id: main.conversationId,
        expectedRevision: null,
        value: {
          turn: 3,
          entries: [{ hash: 'mem-main-1', turn: 3, injectedAt: '2026-12-21T00:00:00.000Z' }],
        },
      });
    });

    // 2. While `fresh` background is STILL running, send a human chat message that enters `awaiting_approval`.
    humanNeedsApproval = true;
    const humanReceipt = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-during-fresh-1',
      text: 'Hello while background is running!',
    });
    const awaitingSnap = await eventually(async () => {
      const snap = await bundle.chat.get(baseContext, main.conversationId);
      return snap?.status === 'awaiting_approval' ? snap : null;
    });
    assert.equal(
      awaitingSnap.turnMessageId,
      humanReceipt.message.messageId,
      'ChatSnapshot must project the active human turn rather than the older isolated fresh background turn',
    );
    await bundle.chat.respondApproval(
      baseContext,
      main.conversationId,
      'human-ap-1',
      'allow',
      awaitingSnap.runId,
    );
    assert.equal(approvedRefs.length, 1);

    await eventually(async () => {
      const turn = await findTurn(main.conversationId, humanReceipt.turn.turnId);
      return turn?.state === 'succeeded';
    });
    assert.equal(
      sendCalls.length,
      2,
      'human message must dispatch immediately without waiting for fresh background run',
    );

    // 3. Interrupting an active human turn on `:main` via `chat.interrupt` must NOT cancel the isolated `:fresh` run.
    holdHumanCancel = true;
    const cancelHumanReceipt = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-interrupt-during-fresh',
      text: 'Interruptible human turn',
    });
    await humanCancelStarted.promise;
    await bundle.chat.interrupt(baseContext, main.conversationId);
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, cancelHumanReceipt.turn.turnId);
      return turn?.state === 'cancelled';
    });
    assert.equal(
      (await findTurn(main.conversationId, bgReceipt.turn.turnId))?.state,
      'running',
      'isolated fresh background run must remain running after chat.interrupt cancels the main human turn',
    );

    // Release the fresh background run and verify clean completion + preserved Main memory window.
    releaseFresh.resolve();
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, bgReceipt.turn.turnId);
      return turn?.state === 'succeeded';
    });
    const memoryAfterFresh = await storage.transaction(baseContext, (tx) =>
      tx.get('conversation-memory-context', main.conversationId),
    );
    assert.deepEqual(memoryAfterFresh?.value?.entries, [
      { hash: 'mem-main-1', turn: 3, injectedAt: '2026-12-21T00:00:00.000Z' },
    ]);

    // 4. Verify `sessionPolicy: 'reuse'` background work still serializes on `:main` (never races bound session).
    holdReuseBg = true;
    const reuseReceipt = await bundle.conversations.enqueueBackground(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'reuse-bg-1',
      text: 'Reuse background task',
      displayText: '',
      trigger: { kind: 'platform', sourceId: 'sched-reuse', summary: 'Reuse inspection' },
      policy: { sessionPolicy: 'reuse' },
    });
    await reuseBgStarted.promise;
    const sendsWhileReuseActive = sendCalls.length;
    const queuedBehindReuse = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-behind-reuse',
      text: 'Wait for reuse background to finish',
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      sendCalls.length,
      sendsWhileReuseActive,
      'human turn must stay serialized behind an in-flight reuse background turn on the shared bound session',
    );
    releaseReuseBg.resolve();
    await eventually(async () => {
      const reuseTurn = await findTurn(main.conversationId, reuseReceipt.turn.turnId);
      const humanTurn = await findTurn(main.conversationId, queuedBehindReuse.turn.turnId);
      return reuseTurn?.state === 'succeeded' && humanTurn?.state === 'succeeded';
    });

    // 5. When both a `:main` human turn and a newer `:fresh` background turn end in `unknown_outcome`,
    // `chat.reconcile` (without turnId) prioritizes `:main` rather than wedging on `:fresh`.
    disconnectMainAndFresh = true;
    const droppedHuman = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-unknown-outcome',
      text: 'Human turn that drops',
    });
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, droppedHuman.turn.turnId);
      return turn?.outcomeUnconfirmed === true;
    });
    const droppedFresh = await bundle.conversations.enqueueBackground(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'fresh-unknown-outcome',
      text: 'Newer fresh turn that also drops',
      displayText: '',
      trigger: { kind: 'platform', sourceId: 'sched-drop', summary: 'Dropped fresh' },
      policy: { sessionPolicy: 'fresh' },
    });
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, droppedFresh.turn.turnId);
      return turn?.outcomeUnconfirmed === true;
    });
    disconnectMainAndFresh = false;
    await bundle.chat.reconcile(baseContext, main.conversationId);
    const reconciledHuman = await findTurn(main.conversationId, droppedHuman.turn.turnId);
    assert.equal(reconciledHuman?.outcomeUnconfirmed, undefined);
    assert.equal(reconciledHuman?.state, 'cancelled');

    // 6. On a Goal conversation (`purpose: 'goal'`), after a `:main` setup turn finishes,
    // a scheduled `fresh` background turn exposes its completed run (`snapshot.runId` / `status` / `chat.run`)
    // instead of remaining stuck on the earlier setup turn.
    const goalConv = await bundle.conversations.goal(baseContext, {
      goalId: 'goal-fresh-projection',
      title: 'Scheduled Goal Projection',
    });
    const goalSetup = await bundle.conversations.send(baseContext, {
      conversationId: goalConv.conversationId,
      clientMessageId: 'goal-setup-turn',
      text: 'Configure scheduled goal',
    });
    const goalSetupTurn = await eventually(async () => {
      const turn = await findTurn(goalConv.conversationId, goalSetup.turn.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });
    const goalFresh = await bundle.conversations.enqueueBackground(baseContext, {
      conversationId: goalConv.conversationId,
      clientMessageId: 'goal-fresh-scheduled-1',
      text: 'Run scheduled fresh check',
      displayText: '',
      trigger: { kind: 'platform', sourceId: 'goal-sched-1', summary: 'Scheduled Goal check' },
      policy: { sessionPolicy: 'fresh' },
    });
    const goalFreshTurn = await eventually(async () => {
      const turn = await findTurn(goalConv.conversationId, goalFresh.turn.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });
    const goalSnap = await bundle.chat.get(baseContext, goalConv.conversationId);
    assert.equal(goalSnap.status, 'succeeded');
    assert.notEqual(goalSnap.runId, goalSetupTurn.runId);
    assert.equal(goalSnap.runId, goalFreshTurn.runId);
    const goalRecordedRun = await bundle.chat.run(
      baseContext,
      goalConv.conversationId,
      goalSnap.runId,
    );
    assert.equal(goalRecordedRun.trigger.kind, 'platform');
  },
);

test(
  'ConversationsService bounds hh.wake-continue retries and automated Main-Goal and subagent wake-now hops while allowing parallel sibling subagent fan-in',
  { timeout: 15_000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'hh-conv-circuit-breakers-'));
    const storage = await openSqliteStorage({ dataRoot: dir });
    let holdGoalTurn = false;
    let goalTurnStarted = Promise.withResolvers();
    let releaseGoalTurn = Promise.withResolvers();
    let holdMainTurn = false;
    let mainTurnStarted = Promise.withResolvers();
    let releaseMainTurn = Promise.withResolvers();
    let steerEnabled = false;
    const steerCalls = [];
    const sendCalls = [];
    let wakeInterruptRemaining = 0;

    const adapter = {
      capabilities: async () => ({
        kind: 'codex',
        version: 'fixture',
        supportsResume: false,
        supportsSteer: steerEnabled,
        supportsCurrentRunSteer: steerEnabled,
        supportsInterrupt: true,
        supportsToolBridge: true,
        promptModes: ['append'],
        enforcement: 'cooperative',
      }),
      async createSession() {
        return {
          runtimeSessionId: randomUUID(),
          nativeSessionId: randomUUID(),
          kind: 'codex',
          state: 'ready',
        };
      },
      async closeSession() {},
      async send(input) {
        sendCalls.push({
          runId: input.runId,
          triggerKind: input.context.runTrigger?.kind ?? 'human',
          instruction: input.context.instruction,
        });
        return {
          runId: input.runId,
          attemptId: input.attemptId,
          nativeRunId: randomUUID(),
          nativeSessionId: input.runtimeSessionId,
        };
      },
      async *observe(handle) {
        const call = sendCalls.find((c) => c.runId === handle.runId);
        yield { type: 'started', nativeRunId: handle.nativeRunId, sequence: 1 };
        if (holdGoalTurn && call?.instruction?.includes('Hold Goal while hop arrives')) {
          holdGoalTurn = false;
          goalTurnStarted.resolve();
          await releaseGoalTurn.promise;
        }
        if (holdMainTurn && call?.instruction?.includes('Hold Main with live steer enabled')) {
          holdMainTurn = false;
          mainTurnStarted.resolve();
          await releaseMainTurn.promise;
        }
        if (wakeInterruptRemaining > 0) {
          wakeInterruptRemaining--;
          yield {
            type: 'terminal',
            state: 'failed',
            failureReason: 'runtime_wake_interrupted',
            nativeRunId: handle.nativeRunId,
            sequence: 2,
          };
          return;
        }
        yield {
          type: 'text',
          nativeRunId: handle.nativeRunId,
          sequence: 2,
          itemId: 'item-' + handle.runId,
          mode: 'append',
          text: 'Completed turn',
        };
        yield {
          type: 'terminal',
          state: 'succeeded',
          nativeRunId: handle.nativeRunId,
          sequence: 3,
        };
      },
      async interrupt() {
        return { status: 'accepted' };
      },
      async steer(handle, prompt) {
        steerCalls.push({ runId: handle.runId, prompt });
        return { status: 'accepted' };
      },
      async reconcile() {
        return { state: 'unknown_outcome' };
      },
    };

    const replyFallbackOrigins = [];
    const bundle = createRuntimeConversationService({
      storage,
      runtimeProfileId: 'codex',
      pollIntervalMs: 25,
      maxWakeContinueAttempts: 2,
      maxAutomationHops: 3,
      deliverReplyFallback: async (_ctx, text, origin) => {
        replyFallbackOrigins.push({ text, origin });
      },
      runtimes: {
        list: () => [{ profileId: 'codex', kind: 'codex', hostId: 'local' }],
        acquire: async () => adapter,
      },
    });

    t.after(async () => {
      releaseGoalTurn.resolve();
      releaseMainTurn.resolve();
      await bundle.close();
      await storage.close();
      await rm(dir, { recursive: true, force: true });
    });

    const main = await bundle.conversations.main(baseContext);
    const findTurn = async (conversationId, turnId) => {
      const snap = await bundle.conversations.snapshot(baseContext, conversationId);
      return snap.turns.find((turn) => turn.turnId === turnId);
    };

    // 1. Bounded `hh.wake-continue`: maxWakeContinueAttempts = 2 -> 1 human + 2 retries = 3 runs max when all fail.
    const beforeWakeCount = sendCalls.length;
    wakeInterruptRemaining = 99;
    await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-wake-loop',
      text: 'Trigger wake interruption loop',
    });
    await eventually(() => sendCalls.length >= beforeWakeCount + 3);
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(
      sendCalls.length,
      beforeWakeCount + 3,
      'wake-continue must stop after maxWakeContinueAttempts (2 retries) instead of looping forever',
    );
    wakeInterruptRemaining = 0;

    // Also verify retry #2 preserves root human `replyToRunId` provenance when attempt 2 succeeds.
    replyFallbackOrigins.length = 0;
    wakeInterruptRemaining = 2; // initial human run + retry #1 fail; retry #2 succeeds!
    const rootHuman = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-wake-recover-attempt-2',
      text: 'Recover on second wake-continue retry',
    });
    const rootHumanTurn = await eventually(async () => {
      const turn = await findTurn(main.conversationId, rootHuman.turn.turnId);
      return turn?.runId ? turn : null;
    });
    await eventually(() => replyFallbackOrigins.length >= 1);
    assert.equal(
      replyFallbackOrigins.at(-1).origin.replyToRunId,
      rootHumanTurn.runId,
      'second wake-continue attempt must preserve root human runId in replyToRunId',
    );

    // 2. Main <-> Goal automated `wake: 'now'` hop circuit breaker (maxAutomationHops = 3).
    const goal = await storage.goals.create(baseContext.scope, {
      ownerPrincipalId: baseContext.principalId,
      homeConversationId: main.conversationId,
      title: 'Ping-pong Goal',
      description: 'Test hop circuit breaker',
      kind: 'ongoing',
    });

    const seedHuman = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-seed-hop',
      text: 'Coordinate goal',
    });
    const seedTurn = await eventually(async () => {
      const turn = await findTurn(main.conversationId, seedHuman.turn.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });

    // Hop 1: Main -> Goal (`goals_advance`, depth = 1)
    const hop1 = await advanceGoal({ storage, conversations: bundle.conversations }, baseContext, {
      goalId: goal.goalId,
      instruction: 'Hop 1 to Goal',
      wake: 'now',
      origin: { conversationId: main.conversationId, runId: seedTurn.runId },
      operationId: 'op-hop-1',
    });
    assert.ok(hop1.turnId, 'hop 1 must enqueue an active turn');
    const hop1Turn = await eventually(async () => {
      const turn = await findTurn(hop1.conversationId, hop1.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });

    // Hop 2: Goal -> Main (`goals_notify`, depth = 2)
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Hop 2 back to Main',
      wake: 'now',
      origin: { conversationId: hop1.conversationId, runId: hop1Turn.runId },
      operationId: 'op-hop-2',
    });
    const hop2Turn = await eventually(async () => {
      const snap = await bundle.conversations.snapshot(baseContext, main.conversationId);
      const latest = snap.turns.at(-1);
      return latest?.state === 'succeeded' && latest.runId && latest.runId !== seedTurn.runId
        ? latest
        : null;
    });

    // Hop 3: Main -> Goal (`goals_advance`, depth = 3 == maxAutomationHops)
    const hop3 = await advanceGoal({ storage, conversations: bundle.conversations }, baseContext, {
      goalId: goal.goalId,
      instruction: 'Hop 3 to Goal',
      wake: 'now',
      origin: { conversationId: main.conversationId, runId: hop2Turn.runId },
      operationId: 'op-hop-3',
    });
    assert.ok(hop3.turnId, 'hop 3 (at limit) must still enqueue');
    const hop3Turn = await eventually(async () => {
      const turn = await findTurn(hop3.conversationId, hop3.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });

    // Hop 4: Goal -> Main (`goals_notify`, depth = 4 > 3) -> downgraded to 'held' (no new Run, message retained!)
    const runsBeforeHop4 = sendCalls.length;
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Hop 4 should be circuit-broken to held',
      wake: 'now',
      origin: { conversationId: hop3.conversationId, runId: hop3Turn.runId },
      operationId: 'op-hop-4',
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      sendCalls.length,
      runsBeforeHop4,
      'hop 4 exceeding maxAutomationHops must not wake a new run',
    );

    // Human message resets hop budget so subsequent `advanceGoal(wake: 'now')` queues normally.
    const resetHuman = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-reset-hop',
      text: 'Human intervenes and resets hop budget',
    });
    const resetTurn = await eventually(async () => {
      const turn = await findTurn(main.conversationId, resetHuman.turn.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });
    const afterReset = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'Fresh hop after reset',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: resetTurn.runId },
        operationId: 'op-hop-after-reset',
      },
    );
    assert.ok(afterReset.turnId, 'human intervention must reset automation hop depth');
    await eventually(async () => {
      const turn = await findTurn(afterReset.conversationId, afterReset.turnId);
      return turn?.state === 'succeeded';
    });

    // 3. `steer -> not_supported -> fallback enqueue` preserves `automationDepth` and enforces `maxAutomationHops`.
    holdGoalTurn = true;
    goalTurnStarted = Promise.withResolvers();
    releaseGoalTurn = Promise.withResolvers();
    await bundle.conversations.send(baseContext, {
      conversationId: afterReset.conversationId,
      clientMessageId: 'goal-active-human',
      text: 'Hold Goal while hop arrives',
    });
    await goalTurnStarted.promise;
    const runsWhileGoalBusy = sendCalls.length;
    const steerFallbackAtLimit = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'Depth 3 hop arriving while Goal is running (steer not_supported fallback)',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: hop2Turn.runId }, // depth 2 -> 3
        operationId: 'op-steer-fallback-depth3',
      },
    );
    const overLimitWhileActive = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'Depth 4 hop arriving while Goal is running',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: hop3Turn.runId }, // depth 3 -> 4 (> 3 -> held)
        operationId: 'op-steer-fallback-depth4',
      },
    );
    assert.equal(
      overLimitWhileActive.turnId,
      undefined,
      'over-limit hop falling back from not_supported steer must downgrade to held without enqueuing a turn',
    );
    releaseGoalTurn.resolve();
    const depth3FallbackTurn = await eventually(async () => {
      const snap = await bundle.conversations.snapshot(
        baseContext,
        steerFallbackAtLimit.conversationId,
      );
      const latest = snap.turns.at(-1);
      return latest?.state === 'succeeded' && sendCalls.length === runsWhileGoalBusy + 1
        ? latest
        : null;
    });
    const runsBeforePostFallbackNotify = sendCalls.length;
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Hop 4 after steer fallback must still be circuit-broken',
      wake: 'now',
      origin: {
        conversationId: steerFallbackAtLimit.conversationId,
        runId: depth3FallbackTurn.runId,
      },
      operationId: 'op-post-steer-fallback-hop4',
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      sendCalls.length,
      runsBeforePostFallbackNotify,
      'steer not_supported fallback must preserve automationDepth so subsequent hop 4 is circuit-broken',
    );

    // 4. `subagent:` `wake: 'now'` deliveries: 4 parallel sibling subagent completions sharing the same
    // depth-2 parent (`hop2Turn.runId`) all inherit depth 2 -> 3 (fan-in allowed), whereas a chained
    // recursive subagent completion from one of those depth-3 turns (`3 + 1 = 4 > 3`) is downgraded to 'held'.
    const siblingTurns = [];
    for (let i = 0; i < 4; i++) {
      const receipt = await bundle.conversations.deliver(baseContext, {
        conversationId: main.conversationId,
        clientMessageId: `subagent-sibling-${i}`,
        wake: 'now',
        steer: false,
        displayText: '',
        sourceRef: `subagent:child-${i}:nat-${i}`,
        parentRunId: hop2Turn.runId,
        trigger: {
          kind: 'platform',
          sourceId: `subagent-sibling-${i}`,
          summary: 'Background subagent returned a result',
        },
        text: `Subagent sibling result ${i}`,
      });
      assert.equal(
        receipt.status,
        'queued',
        `sibling subagent ${i} from depth-2 parent must enqueue at depth 3`,
      );
      siblingTurns.push(receipt.turn);
    }
    const lastSiblingTurn = await eventually(async () => {
      const turn = await findTurn(main.conversationId, siblingTurns.at(-1).turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });

    const runsBeforeChainedSubagent = sendCalls.length;
    const chainedOverLimit = await bundle.conversations.deliver(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'subagent-chained-depth-4',
      wake: 'now',
      steer: false,
      displayText: '',
      sourceRef: 'subagent:grandchild:nat-gc',
      parentRunId: lastSiblingTurn.runId, // depth 3 -> 4 > maxAutomationHops (3)
      trigger: {
        kind: 'platform',
        sourceId: 'subagent-chained-depth-4',
        summary: 'Background subagent returned a result',
      },
      text: 'Recursive subagent hop 4 must be held',
    });
    assert.equal(
      chainedOverLimit.status,
      'held',
      'chained recursive subagent wake exceeding maxAutomationHops must downgrade to held',
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(sendCalls.length, runsBeforeChainedSubagent);

    // 5. Sequential recursive `subagent:` chain WITHOUT `parentRunId` (legacy/reconnect path):
    // must increment depth 1 -> 2 -> 3 across executed turns and circuit-break hop 4 to 'held'.
    const resetForLegacySubagent = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-reset-legacy-subagent',
      text: 'Reset before no-parentRunId subagent chain',
    });
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, resetForLegacySubagent.turn.turnId);
      return turn?.state === 'succeeded';
    });
    for (let hop = 1; hop <= 3; hop++) {
      const receipt = await bundle.conversations.deliver(baseContext, {
        conversationId: main.conversationId,
        clientMessageId: `legacy-subagent-hop-${hop}`,
        wake: 'now',
        steer: false,
        displayText: '',
        sourceRef: `subagent:legacy-${hop}:nat-${hop}`,
        trigger: {
          kind: 'platform',
          sourceId: `legacy-subagent-hop-${hop}`,
          summary: 'Background subagent returned a result',
        },
        text: `Sequential subagent hop ${hop}`,
      });
      assert.equal(receipt.status, 'queued', `sequential subagent hop ${hop} must enqueue`);
      await eventually(async () => {
        const turn = await findTurn(main.conversationId, receipt.turn.turnId);
        return turn?.state === 'succeeded';
      });
    }
    const legacyHop4 = await bundle.conversations.deliver(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'legacy-subagent-hop-4',
      wake: 'now',
      steer: false,
      displayText: '',
      sourceRef: 'subagent:legacy-4:nat-4',
      trigger: {
        kind: 'platform',
        sourceId: 'legacy-subagent-hop-4',
        summary: 'Background subagent returned a result',
      },
      text: 'Sequential subagent hop 4 must be held',
    });
    assert.equal(
      legacyHop4.status,
      'held',
      'sequential subagent chain without parentRunId must increment depth and hold hop 4',
    );

    // 6. Steer-capable runtime (`supportsSteer: true`):
    // - An over-limit hop (`hop3Turn.runId` depth 3 -> 4 > 3) arriving while Main is active must NOT live-steer Main (held instead).
    // - An allowed hop (`hop2Turn.runId` depth 2 -> 3 <= 3) live-steers Main AND elevates Main's `automationDepth` to 3,
    //   so a subsequent `advanceGoal(wake: 'now')` from that human-started Main run becomes depth 4 (> 3) and is held!
    steerEnabled = true;
    holdMainTurn = true;
    mainTurnStarted = Promise.withResolvers();
    releaseMainTurn = Promise.withResolvers();
    const liveMainHuman = await bundle.conversations.send(baseContext, {
      conversationId: main.conversationId,
      clientMessageId: 'human-live-steer-main',
      text: 'Hold Main with live steer enabled',
    });
    await mainTurnStarted.promise;
    const liveMainTurn = await eventually(async () => {
      const turn = await findTurn(main.conversationId, liveMainHuman.turn.turnId);
      return turn?.runId ? turn : null;
    });

    const steersBeforeOverLimit = steerCalls.length;
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Over-limit hop 4 must not live-steer active Main run',
      wake: 'now',
      origin: { conversationId: hop3.conversationId, runId: hop3Turn.runId }, // depth 3 -> 4 (> 3)
      operationId: 'op-live-steer-overlimit-hop4',
    });
    assert.equal(
      steerCalls.length,
      steersBeforeOverLimit,
      'over-limit automated hop must downgrade to held instead of live-steering an active run',
    );

    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Allowed hop 3 live-steers active Main run and elevates its automationDepth',
      wake: 'now',
      origin: { conversationId: hop1.conversationId, runId: hop2Turn.runId }, // depth 2 -> 3 (<= 3)
      operationId: 'op-live-steer-allowed-hop3',
    });
    assert.equal(
      steerCalls.length,
      steersBeforeOverLimit + 1,
      'in-budget automated hop should live-steer active steer-capable Main run',
    );

    const advanceAfterSteeredMain = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'Hop 4 emitted by human-started Main after accepting depth-3 automated steer',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: liveMainTurn.runId },
        operationId: 'op-after-live-steered-main-hop4',
      },
    );
    assert.equal(
      advanceAfterSteeredMain.turnId,
      undefined,
      'accepted automated steer must advance active run automationDepth so its next hop (4 > 3) is held',
    );

    releaseMainTurn.resolve();
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, liveMainHuman.turn.turnId);
      return turn?.state === 'succeeded';
    });

    // 7. A human steer into an automation-started Main run must restore the full hop budget.
    holdMainTurn = true;
    mainTurnStarted = Promise.withResolvers();
    releaseMainTurn = Promise.withResolvers();
    const automatedMain = await notifyGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        summary: 'Hold Main with live steer enabled after an automated wake',
        wake: 'now',
        origin: { conversationId: hop1.conversationId, runId: hop1Turn.runId },
        operationId: 'op-automated-main-human-reset',
      },
    );
    await mainTurnStarted.promise;
    const automatedMainTurn = await eventually(async () => {
      const snap = await bundle.conversations.snapshot(baseContext, main.conversationId);
      const turn = snap.turns.find((item) => item.messageId === automatedMain.messageId);
      return turn?.state === 'running' && turn.runId ? turn : null;
    });
    assert.equal(
      sendCalls.find((call) => call.runId === automatedMainTurn.runId)?.triggerKind,
      'session',
    );
    const humanSteer = await bundle.conversations.steer(baseContext, {
      conversationId: main.conversationId,
      runId: automatedMainTurn.runId,
      clientMessageId: 'human-steer-automated-main',
      text: 'Human intervenes in the automation-started run',
    });
    assert.equal(humanSteer.steering?.receipt.status, 'accepted');

    const resetHop1 = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'First hop after human steer',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: automatedMainTurn.runId },
        operationId: 'op-steer-reset-hop-1',
      },
    );
    assert.ok(resetHop1.turnId);
    const resetHop1Turn = await eventually(async () => {
      const turn = await findTurn(resetHop1.conversationId, resetHop1.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });
    const beforeResetHop2 = steerCalls.length;
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Second hop after human steer',
      wake: 'now',
      origin: { conversationId: resetHop1.conversationId, runId: resetHop1Turn.runId },
      operationId: 'op-steer-reset-hop-2',
    });
    assert.equal(steerCalls.length, beforeResetHop2 + 1);

    const resetHop3 = await advanceGoal(
      { storage, conversations: bundle.conversations },
      baseContext,
      {
        goalId: goal.goalId,
        instruction: 'Third hop after human steer',
        wake: 'now',
        origin: { conversationId: main.conversationId, runId: automatedMainTurn.runId },
        operationId: 'op-steer-reset-hop-3',
      },
    );
    assert.ok(resetHop3.turnId, 'human steer must restore all three hops, not just two');
    const resetHop3Turn = await eventually(async () => {
      const turn = await findTurn(resetHop3.conversationId, resetHop3.turnId);
      return turn?.state === 'succeeded' && turn.runId ? turn : null;
    });
    const beforeResetHop4 = steerCalls.length;
    await notifyGoal({ storage, conversations: bundle.conversations }, baseContext, {
      summary: 'Fourth hop after human steer must be held',
      wake: 'now',
      origin: { conversationId: resetHop3.conversationId, runId: resetHop3Turn.runId },
      operationId: 'op-steer-reset-hop-4',
    });
    assert.equal(steerCalls.length, beforeResetHop4);
    releaseMainTurn.resolve();
    await eventually(async () => {
      const turn = await findTurn(main.conversationId, automatedMainTurn.turnId);
      return turn?.state === 'succeeded';
    });
  },
);
