import { compileMemoryInjection } from '../../apps/runtime-service/dist/bootstrap/memory/memory-context.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { compileConversationContext } from '../../packages/context/dist/index.js';
import { createRuntimeConversationService } from '../../packages/conversations/dist/index.js';
import { withGoalContext } from '../../apps/runtime-service/dist/bootstrap/goals/goal-context.js';

const context = {
  scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
  principalId: 'owner',
  requestId: 'goal-delta',
  traceId: 'goal-delta',
};

async function eventually(check) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Goal context delivery timed out');
}

async function fixture(t, options = {}) {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), 'hh-goal-delta-')));
  const storage = await openSqliteStorage({ dataRoot: root });
  const holds = [];
  const releases = [];
  const steering = [];
  const sentInstructions = [];
  const steerOutcomes = [];
  const terminalStates = [...(options.terminalStates ?? [])];
  const workspace = join(root, 'pa');
  await mkdir(workspace, { recursive: true });
  const definition = { scope: context.scope, name: 'Original assistant', workspace };
  const userIdentity = 'Account identifier: fixture';
  const adapter = {
    capabilities: async () => ({ supportsCurrentRunSteer: true }),
    async createSession({ context: pack }) {
      assert.equal(pack.memoryContextWindow, undefined);
      assert.equal(pack.requiredMemoryEpoch, undefined);
      const session = {
        runtimeSessionId: randomUUID(),
        nativeSessionId: randomUUID(),
        kind: 'codex',
        state: 'ready',
      };
      return session;
    },
    async send(input) {
      assert.equal(input.context.memoryContextWindow, undefined);
      assert.equal(input.context.requiredMemoryEpoch, undefined);
      sentInstructions.push(input.context.instruction);
      return {
        runId: input.runId,
        attemptId: input.attemptId,
        nativeRunId: randomUUID(),
        nativeSessionId: input.runtimeSessionId,
      };
    },
    async *observe(handle) {
      const hold = holds.shift();
      yield { type: 'started', nativeRunId: handle.nativeRunId, sequence: 1 };
      if (hold) {
        const action = await Promise.race([
          hold.promise.then(() => 'finish'),
          hold.compact.promise.then(() => 'compact'),
        ]);
        if (action === 'compact') {
          yield { type: 'context_compacted', nativeRunId: handle.nativeRunId, sequence: 2 };
          hold.compacted.resolve();
          await hold.promise;
        }
      }
      yield {
        type: 'terminal',
        nativeRunId: handle.nativeRunId,
        sequence: 3,
        state: terminalStates.shift() ?? 'succeeded',
      };
    },
    async steer(_handle, instruction) {
      steering.push(instruction);
      const outcome = steerOutcomes.shift();
      if (outcome?.started) outcome.started.resolve();
      const receipt = outcome?.promise ? await outcome.promise : outcome;
      if (receipt instanceof Error) throw receipt;
      return receipt ?? { status: 'accepted' };
    },
    reconcile: async () => ({ state: 'unknown_outcome' }),
    closeSession: async () => {},
  };
  const runtimes = {
    list: () => [{ profileId: 'first', kind: 'codex', hostId: 'local' }],
    acquire: async () => adapter,
  };
  const createBundle = (store) =>
    createRuntimeConversationService({
      storage: store,
      runtimes,
      context: withGoalContext(store, {
        compile: async (ctx, input) => {
          const pack = await compileConversationContext(ctx, {
            ...input,
            agentDefinition: definition,
            userIdentity,
          });
          const memory = await compileMemoryInjection(ctx, {
            query: input.trigger.text,
            now: options.now ? options.now() : input.trigger.createdAt,
            previous: input.previousMemoryContextWindow ?? input.previousMemoryContext,
            memoryEpoch: input.memoryEpoch,
            ...(options.windowTurns !== undefined ? { windowTurns: options.windowTurns } : {}),
            ...(options.windowMs !== undefined ? { windowMs: options.windowMs } : {}),
            recalls: [
              {
                source: 'pa',
                partial: false,
                items: [{ content: 'MEMORY_CONTEXT_EVIDENCE', confidence: 0.91 }],
              },
            ],
          });
          if (input.conversation.purpose === 'history') {
            return {
              ...pack,
              memoryContext: memory.hashes,
              initialMemoryContext: memory.initialHashes,
              memoryContextWindow: memory.window,
              recalledMemories: memory.recalledMemories,
              initialRecalledMemories: memory.initialRecalledMemories,
              nativeInstruction: [memory.text, input.trigger.text].filter(Boolean).join('\n\n'),
            };
          }
          return {
            ...pack,
            memoryContext: memory.hashes,
            initialMemoryContext: memory.initialHashes,
            memoryContextWindow: memory.window,
            recalledMemories: memory.recalledMemories,
            initialRecalledMemories: memory.initialRecalledMemories,
            ...(memory.requiredMemoryEpoch && { requiredMemoryEpoch: memory.requiredMemoryEpoch }),
            ...(options.tools && { runtime: { toolNames: options.tools } }),
            instruction: memory.initialText + pack.instruction,
            continuation: memory.text + pack.continuation,
          };
        },
      }),
      runtimeProfileId: 'first',
      pollIntervalMs: 10,
    });
  let bundle = createBundle(storage);
  t.after(async () => {
    for (const release of releases) release();
    await bundle.close();
    await storage.close();
    if (!options.root) await rm(root, { recursive: true, force: true });
  });
  const main = await bundle.conversations.main(context);
  let goal = await storage.goals.create(context.scope, {
    ownerPrincipalId: 'owner',
    homeConversationId: main.conversationId,
    title: '评审材料',
    description: '整理有证据的交付结果',
    kind: 'outcome',
    rules: ['只采用已上线结果'],
    doneWhen: ['材料可供用户核对'],
  });
  const conversation = await bundle.conversations.goal(context, {
    goalId: goal.goalId,
    title: goal.title,
  });
  return {
    main,
    conversation,
    sentInstructions,
    get bundle() {
      return bundle;
    },
    async restart() {
      await bundle.close();
      bundle = createBundle(storage);
    },
    async runTurn(conversationId, text, expectedState = 'succeeded') {
      const receipt = await bundle.conversations.send(context, {
        conversationId,
        text,
        clientMessageId: randomUUID(),
      });
      await eventually(async () =>
        (await bundle.conversations.snapshot(context)).turns.find(
          (turn) => turn.turnId === receipt.turn.turnId && turn.state === expectedState,
        ),
      );
      return sentInstructions.at(-1);
    },
    holdSteer() {
      const gate = { ...Promise.withResolvers(), started: Promise.withResolvers() };
      releases.push(gate.resolve);
      steerOutcomes.push(gate);
      return gate;
    },
    async edit(patch) {
      const result = await storage.goals.update(context.scope, {
        goalId: goal.goalId,
        expectedRevision: goal.revision,
        patch,
      });
      assert.equal(result.status, 'updated');
      goal = result.goal;
    },
    async holdTurn(text, event = false) {
      const hold = {
        ...Promise.withResolvers(),
        compact: Promise.withResolvers(),
        compacted: Promise.withResolvers(),
      };
      releases.push(hold.resolve);
      holds.push(hold);
      const receipt = event
        ? await bundle.conversations.deliver(context, {
            conversationId: main.conversationId,
            text,
            clientMessageId: randomUUID(),
            wake: 'now',
            trigger: { kind: 'event', sourceId: 'test', summary: text },
          })
        : await bundle.conversations.send(context, {
            conversationId: conversation.conversationId,
            text,
            clientMessageId: randomUUID(),
          });
      await eventually(async () =>
        (await bundle.conversations.snapshot(context)).turns.find(
          (turn) => turn.turnId === receipt.turn.turnId && turn.state === 'running',
        ),
      );
      const finish = async (expectedState = 'succeeded') => {
        hold.resolve();
        await eventually(async () =>
          (await bundle.conversations.snapshot(context)).turns.find(
            (turn) => turn.turnId === receipt.turn.turnId && turn.state === expectedState,
          ),
        );
      };
      finish.compact = async () => {
        hold.compact.resolve();
        await hold.compacted.promise;
      };
      return finish;
    },
    async deliverSteer(text, wake = 'next', conversationId = conversation.conversationId) {
      return bundle.conversations.deliver(context, {
        conversationId,
        text,
        clientMessageId: randomUUID(),
        wake,
      });
    },
    async steer(text, conversationId) {
      const receipt = await this.deliverSteer(text, 'next', conversationId);
      assert.equal(receipt.status, 'steering');
      assert.equal(receipt.message.steering.receipt.status, 'accepted');
      return steering.at(-1);
    },
  };
}

test('accepted receipt arriving after compaction cannot restore the pre-compaction snapshots', async (t) => {
  const f = await fixture(t);
  const finish = await f.holdTurn('ORIGINAL_LATE_RECEIPT_REQUEST');
  await f.edit({ description: 'LATEST_GOAL_AFTER_COMPACTION' });
  const gate = f.holdSteer();
  const pending = f.deliverSteer('IN_FLIGHT_DURING_COMPACTION');
  await gate.started.promise;
  await finish.compact();
  gate.resolve({ status: 'accepted' });
  assert.equal((await pending).message.steering.receipt.status, 'accepted');
  const rebuilt = await f.steer('REBUILD_AFTER_LATE_RECEIPT');
  assert.match(rebuilt, /Current Goal[\s\S]*LATEST_GOAL_AFTER_COMPACTION/);
  assert.match(rebuilt, /只采用已上线结果/);
  assert.match(rebuilt, /Account identifier: fixture/);
  assert.match(rebuilt, /MEMORY_CONTEXT_EVIDENCE/);
  assert.doesNotMatch(
    await f.steer('UNCHANGED_AFTER_LATE_RECEIPT'),
    /Current Goal|Goal state changes|LATEST_GOAL_AFTER_COMPACTION|Account identifier|MEMORY_CONTEXT_EVIDENCE/,
  );
  await finish();
  // Post-compaction steered memory is committed once the run succeeds, surviving restart.
  await f.restart();
  const afterRestart = await f.runTurn(
    f.conversation.conversationId,
    'FOLLOWUP_AFTER_POST_COMPACT',
  );
  assert.doesNotMatch(afterRestart, /MEMORY_CONTEXT_EVIDENCE/);
});

test('a cold Main retries undelivered memory and deduplicates only after success', async (t) => {
  const f = await fixture(t, { terminalStates: ['succeeded', 'failed', 'succeeded', 'succeeded'] });
  const id = f.main.conversationId;
  assert.match(await f.runTurn(id, 'First question'), /MEMORY_CONTEXT_EVIDENCE/);
  await f.restart();
  assert.match(await f.runTurn(id, 'Compare notes', 'failed'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.match(await f.runTurn(id, 'Try again'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.doesNotMatch(await f.runTurn(id, 'Continue'), /MEMORY_CONTEXT_EVIDENCE/);
});

test('a user steering a cold Main event gets missing evidence exactly once', async (t) => {
  const f = await fixture(t);
  const id = f.main.conversationId;
  assert.match(await f.runTurn(id, 'Read the original'), /MEMORY_CONTEXT_EVIDENCE/);
  await f.restart();
  const finish = await f.holdTurn('Automatic report', true);
  assert.doesNotMatch(f.sentInstructions.at(-1), /MEMORY_CONTEXT_EVIDENCE/);
  assert.match(await f.steer('Compare my projects', id), /MEMORY_CONTEXT_EVIDENCE/);
  assert.doesNotMatch(await f.steer('Show the differences', id), /MEMORY_CONTEXT_EVIDENCE/);
  await finish();
  assert.doesNotMatch(await f.runTurn(id, 'Continue'), /MEMORY_CONTEXT_EVIDENCE/);
});

test('only a host continuation finishes the interrupted Main question with fresh evidence', async (t) => {
  const f = await fixture(t);
  const id = f.main.conversationId;
  assert.match(await f.runTurn(id, 'Check the contract'), /MEMORY_CONTEXT_EVIDENCE/);
  await f.restart();
  const platformTurn = async (sourceId, sourceRef) => {
    const receipt = await f.bundle.conversations.deliver(context, {
      conversationId: id,
      clientMessageId: randomUUID(),
      text: 'Check the contract',
      trigger: { kind: 'platform', sourceId, summary: 'Update' },
      wake: 'now',
      sourceRef,
    });
    await eventually(async () =>
      (await f.bundle.conversations.snapshot(context)).turns.find(
        (turn) => turn.turnId === receipt.turn.turnId && turn.state === 'succeeded',
      ),
    );
    return f.sentInstructions.at(-1);
  };
  assert.doesNotMatch(
    await platformTurn('other', 'wake-continue:previous'),
    /MEMORY_CONTEXT_EVIDENCE/,
  );
  assert.doesNotMatch(await platformTurn('hh.wake-continue', 'other'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.match(
    await platformTurn('hh.wake-continue', 'wake-continue:previous'),
    /MEMORY_CONTEXT_EVIDENCE/,
  );
  assert.doesNotMatch(await f.runTurn(id, 'Continue'), /MEMORY_CONTEXT_EVIDENCE/);
});

test('a full Main request recompiles when acquisition replaces the memory recipient', async (t) => {
  const options = { tools: ['events_search'] };
  const f = await fixture(t, options);
  const id = f.main.conversationId;
  assert.match(await f.runTurn(id, 'First question'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.doesNotMatch(await f.runTurn(id, 'Keep reading'), /MEMORY_CONTEXT_EVIDENCE/);
  options.tools = [];
  assert.match(await f.runTurn(id, 'Compare notes'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.doesNotMatch(await f.runTurn(id, 'Continue'), /MEMORY_CONTEXT_EVIDENCE/);
  assert.equal(f.sentInstructions.length, 4);
});

test('persisted Goal memory window deduplicates across service restarts and ages out after window turns', async (t) => {
  const f = await fixture(t, { windowTurns: 2 });
  const goalId = f.conversation.conversationId;

  // Turn 1: injects memory and persists window at turn 1.
  const turn1 = await f.runTurn(goalId, 'TURN_1');
  assert.match(turn1, /MEMORY_CONTEXT_EVIDENCE/);

  // Restart runtime conversation service (live sessions wiped; fresh native session created).
  await f.restart();

  // Turn 2 (1 turn later, across restart): still within windowTurns=2 -> deduplicated!
  const turn2 = await f.runTurn(goalId, 'TURN_2');
  assert.doesNotMatch(turn2, /MEMORY_CONTEXT_EVIDENCE/);

  // Turn 3 (2 turns later): still within windowTurns=2 -> deduplicated and NOT refreshed!
  const turn3 = await f.runTurn(goalId, 'TURN_3');
  assert.doesNotMatch(turn3, /MEMORY_CONTEXT_EVIDENCE/);

  // Turn 4 (3 turns after Turn 1 > windowTurns=2): aged out -> recalled again!
  const turn4 = await f.runTurn(goalId, 'TURN_4');
  assert.match(turn4, /MEMORY_CONTEXT_EVIDENCE/);
});

test('sidechat persists conversation memory dedup window across codex releaseAfterRun', async (t) => {
  const f = await fixture(t, { windowTurns: 6 });
  const sidechat = await f.bundle.conversations.create(context, {
    clientConversationId: randomUUID(),
    historyProfileId: 'first',
    title: 'Sidechat dedup test',
  });

  // Turn 1: injects memory; codex sidechat releases and deletes its LiveSession after run.
  const turn1 = await f.runTurn(sidechat.conversationId, 'SIDECHAT_TURN_1');
  assert.match(turn1, /MEMORY_CONTEXT_EVIDENCE/);

  // Turn 2: LiveSession was deleted, yet persisted conversation window still deduplicates.
  const turn2 = await f.runTurn(sidechat.conversationId, 'SIDECHAT_TURN_2');
  assert.doesNotMatch(turn2, /MEMORY_CONTEXT_EVIDENCE/);
});

test('failed turns do not pollute the persisted conversation memory window', async (t) => {
  const f = await fixture(t, { terminalStates: ['failed', 'succeeded'] });
  const mainId = f.main.conversationId;

  // Turn 1 fails: its injected memory must not be committed to the persisted window.
  const turn1 = await f.runTurn(mainId, 'FAILING_TURN', 'failed');
  assert.match(turn1, /MEMORY_CONTEXT_EVIDENCE/);

  // Turn 2 still receives the memory since Turn 1 failed.
  const turn2 = await f.runTurn(mainId, 'RECOVERY_TURN', 'succeeded');
  assert.match(turn2, /MEMORY_CONTEXT_EVIDENCE/);
});

test('context_compacted clears persisted conversation memory window across restarts', async (t) => {
  const f = await fixture(t, { windowTurns: 6 });
  const finish = await f.holdTurn('COMPACTING_TURN');
  await finish.compact();
  await finish();

  // Even after restarting following compaction, the cleared window lets memory be recalled again.
  await f.restart();
  const afterRestart = await f.runTurn(f.conversation.conversationId, 'AFTER_COMPACT_RESTART');
  assert.match(afterRestart, /MEMORY_CONTEXT_EVIDENCE/);
});

test('accepted steer during a run that later fails does not commit memory to the persisted window', async (t) => {
  const f = await fixture(t, { terminalStates: ['failed', 'succeeded'] });
  const finish = await f.holdTurn('RUN_WITH_STEER_THAT_FAILS');
  // Accepted steer deduplicates in-run via pendingContext.memory, but must not commit to storage yet.
  assert.doesNotMatch(await f.steer('MID_RUN_STEER'), /MEMORY_CONTEXT_EVIDENCE/);
  await finish('failed');

  // Because the run failed, the persisted window stays clean and the next turn receives the memory.
  await f.restart();
  const nextTurn = await f.runTurn(f.conversation.conversationId, 'AFTER_FAILED_STEERED_RUN');
  assert.match(nextTurn, /MEMORY_CONTEXT_EVIDENCE/);
});

for (const purpose of ['main', 'goal']) {
  for (const state of ['failed', 'cancelled']) {
    test(purpose + ' restores the full baseline after an initial ' + state + ' turn', async (t) => {
      const f = await fixture(t, {
        terminalStates: ['succeeded', state, 'succeeded', 'succeeded'],
      });
      const id = (purpose === 'goal' ? f.conversation : f.main).conversationId;
      await f.runTurn(id, 'Remember metric 7312');
      await f.restart();
      await f.runTurn(id, 'Interrupted first attempt', state);
      const restored = await f.runTurn(id, 'Try again');
      assert.match(restored, /Remember metric 7312/);
      assert.match(restored, /Account identifier: fixture/);
      if (purpose === 'goal') assert.match(restored, /整理有证据的交付结果/);
      const next = await f.runTurn(id, 'Continue');
      assert.doesNotMatch(next, /Remember metric 7312/);
    });

    test(
      purpose + ' continues without re-injecting history after a mid-session ' + state + ' turn',
      async (t) => {
        const f = await fixture(t, {
          terminalStates: ['succeeded', state, 'succeeded'],
        });
        const id = (purpose === 'goal' ? f.conversation : f.main).conversationId;
        await f.runTurn(id, 'Remember metric 7312');
        await f.runTurn(id, 'Mid-session interrupted turn', state);
        const resumed = await f.runTurn(id, 'Continue after mid-session failure');
        assert.doesNotMatch(resumed, /Remember metric 7312/);
        assert.match(resumed, /Account identifier: fixture/);
      },
    );
  }
}

test('a held decision survives a restart after another Goal turn consumed it', async (t) => {
  const f = await fixture(t);
  const id = f.conversation.conversationId;
  const main = f.main.conversationId;
  const update = (text) => {
    const runId = randomUUID();
    return f.bundle.conversations.deliver(context, {
      conversationId: id,
      clientMessageId: randomUUID(),
      wake: 'next',
      text,
      sourceRef: `session:${main}:${runId}`,
      trigger: { kind: 'session', conversationId: main, runId, summary: text },
    });
  };
  const finish = await f.holdTurn('Review the active contract');
  const initial = await update('USER_PICKED_OPTION_B');
  assert.equal(initial.message.steering.receipt.status, 'accepted');
  await finish();
  assert.equal((await update('USER_CORRECTED_TO_C')).status, 'held');
  const consumed = await f.runTurn(id, 'Verify the receipt');
  assert.match(consumed, /Handled by Main.*USER_CORRECTED_TO_C/);
  assert.doesNotMatch(await f.runTurn(id, 'Continue'), /USER_CORRECTED_TO_C/);
  await f.restart();
  const restored = await f.runTurn(id, 'Which choice was last?');
  assert.match(
    restored,
    /accepted, execution unconfirmed[^\n]*USER_PICKED_OPTION_B[\s\S]*historical update[^\n]*USER_CORRECTED_TO_C/,
  );
  assert.equal(restored.split('USER_CORRECTED_TO_C').length, 2);
  assert.doesNotMatch(restored, /Handled by Main.*USER_CORRECTED_TO_C/);
  assert.doesNotMatch(await f.runTurn(main, 'Unrelated question'), /USER_CORRECTED_TO_C/);
});

test('a scheduled Goal reuse sees its pending Main facts without consuming other held inputs', async (t) => {
  const f = await fixture(t);
  const id = f.conversation.conversationId;
  const main = f.main.conversationId;
  const q = f.bundle.conversations;
  await f.runTurn(id, 'Prepare a review');
  await q.deliver(context, {
    conversationId: id,
    clientMessageId: randomUUID(),
    text: 'PRIVATE_HELD_QUESTION',
    wake: 'next',
  });
  await q.deliver(context, {
    conversationId: id,
    clientMessageId: randomUUID(),
    text: 'DECIDED_BY_OWNER',
    sourceRef: `session:${main}:report`,
    trigger: { kind: 'session', conversationId: main, runId: 'report', summary: 'Decision' },
    wake: 'next',
  });
  for (const sessionPolicy of ['fresh', 'reuse']) {
    const { turn } = await q.enqueueBackground(context, {
      conversationId: id,
      clientMessageId: randomUUID(),
      text: 'Review receipts only',
      trigger: { kind: 'platform', sourceId: 'review', summary: 'Review' },
      policy: { sessionPolicy },
    });
    await eventually(async () =>
      (await q.snapshot(context)).turns.some(
        (t) => t.turnId === turn.turnId && t.state === 'succeeded',
      ),
    );
    const sent = f.sentInstructions.at(-1);
    assert.doesNotMatch(sent, /PRIVATE_HELD_QUESTION/);
    assert.equal(sent.includes('DECIDED_BY_OWNER'), sessionPolicy === 'reuse');
  }
  const next = await f.runTurn(id, 'Continue');
  assert.match(next, /PRIVATE_HELD_QUESTION/);
  assert.match(next, /DECIDED_BY_OWNER/);
});
