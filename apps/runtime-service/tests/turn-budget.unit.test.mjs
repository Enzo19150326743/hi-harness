import assert from 'node:assert/strict';
import { test } from 'node:test';
import { transformConversationPrompt } from '../dist/bootstrap/conversations/conversation-prompts.js';

const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'g' },
  principalId: 'a',
  requestId: 'r',
  traceId: 'r',
};
const plugins = {
  transformPrompt: async (_context, prompt) => ({ text: prompt.text, applied: [] }),
};
const pack = {
  scope: context.scope,
  owner: { kind: 'conversation', conversationId: 'c' },
  contextId: 'input',
  checkpointVersion: 1,
  promptRef: { id: 'fixture', version: '1' },
  instruction: 'full input',
  continuation: 'next input',
  sourceRefs: [],
  inputVersions: {},
  tokenBudget: 4096,
};
function input(kind = 'event', extra = {}) {
  return {
    conversation: { conversationId: 'c', purpose: 'goal' },
    runTrigger: { kind, sourceId: 'event', summary: 'background' },
    trigger: { messageId: 'input', text: 'material', seq: 1, role: 'system' },
    messages: [],
    ...extra,
  };
}
function snapshot(ratio, extra = {}) {
  return {
    limit: 100_000_000,
    usedRatio: ratio,
    remainingTokens: Math.max(0, Math.round((1 - ratio) * 100_000_000)),
    cycleEnd: '2026-11-26T00:00:00.000Z',
    timezone: 'Asia/Shanghai',
    reminderStage:
      ratio >= 1
        ? 'exhausted'
        : ratio > 0.75
          ? 'near_limit'
          : ratio > 0.5
            ? 'restrained'
            : 'abundant',
    remindersEnabled: true,
    mergeLevel: ratio <= 0.5 ? 'normal' : ratio > 0.75 ? 'conservative' : 'restrained',
    ...extra,
  };
}
const reminders = (text) =>
  (text.match(/Background budget is (?:constrained|tight)/g) ?? []).length;
async function render(currentInput, value, currentPack = pack) {
  let reads = 0;
  const result = await transformConversationPrompt(
    plugins,
    context,
    currentInput,
    currentPack,
    undefined,
    async () => {
      reads++;
      return value;
    },
  );
  return { result, reads };
}

test('human and session inputs never read the budget, including an input steering a background Run', async () => {
  for (const kind of ['human', 'session']) {
    const result = await transformConversationPrompt(
      plugins,
      context,
      input('event', {
        inputTrigger: { kind },
        previousBackgroundBudgetStage: 'near_limit',
        trigger: { text: 'user instruction', seq: 2, steering: { runId: 'r' } },
      }),
      pack,
      undefined,
      async () => {
        throw new Error('user must not read budget');
      },
    );
    assert.equal(reminders(result.instruction), 0);
    assert.equal(result.backgroundBudgetStage, undefined);
  }
});

test('middle stage only repeats on a new Run or changed accepted stage; high stage repeats per input', async () => {
  const steering = input('platform', {
    trigger: { text: 'scheduled followup', seq: 2, steering: { runId: 'r' } },
    previousBackgroundBudgetStage: 'restrained',
  });
  assert.equal(reminders((await render(steering, snapshot(0.6))).result.continuation), 0);
  assert.equal(
    reminders(
      (await render({ ...steering, previousBackgroundBudgetStage: 'abundant' }, snapshot(0.6)))
        .result.continuation,
    ),
    1,
  );
  assert.equal(
    reminders(
      (await render({ ...steering, previousBackgroundBudgetStage: undefined }, snapshot(0.6)))
        .result.continuation,
    ),
    1,
  );
  assert.equal(
    reminders(
      (
        await render(
          input('platform', { previousBackgroundBudgetStage: 'restrained' }),
          snapshot(0.6),
        )
      ).result.continuation,
    ),
    1,
  );
  for (let n = 0; n < 2; n++)
    assert.equal(
      reminders(
        (await render({ ...steering, previousBackgroundBudgetStage: 'near_limit' }, snapshot(0.8)))
          .result.continuation,
      ),
      1,
    );
  for (const value of [snapshot(0.1), snapshot(0.8, { limit: null })]) {
    const { result } = await render(steering, value);
    assert.equal(reminders(result.continuation), 0);
    assert.equal(result.backgroundBudgetStage, 'abundant');
  }
});

test('recovery emits one explicit cancellation for rollover, raised limit and unlimited; subsequent input is quiet', async () => {
  for (const current of [snapshot(0), snapshot(0.4), snapshot(0.9, { limit: null })]) {
    for (const previous of ['restrained', 'near_limit', 'exhausted']) {
      const { result } = await render(
        input('event', { previousBackgroundBudgetStage: previous }),
        current,
      );
      assert.match(result.instruction, /Previous budget restrictions no longer apply/);
      assert.match(result.continuation, /Resume normal work/);
      assert.equal(result.backgroundBudgetStage, 'abundant');
      const next = await render(
        input('event', { previousBackgroundBudgetStage: result.backgroundBudgetStage }),
        current,
      );
      assert.doesNotMatch(next.result.instruction, /Background budget/);
    }
  }
  const human = await render(
    input('human', { previousBackgroundBudgetStage: 'near_limit' }),
    snapshot(0.1),
  );
  assert.doesNotMatch(human.result.instruction, /Background budget/);
  assert.equal(human.result.backgroundBudgetStage, undefined);
});

test('disabled reminders never inject or overwrite the last accepted stage; re-enabling can restore', async () => {
  for (const ratio of [0.1, 0.6, 0.9, 1.1]) {
    const disabled = await render(
      input('event', { previousBackgroundBudgetStage: 'near_limit' }),
      snapshot(ratio, { remindersEnabled: false }),
    );
    assert.doesNotMatch(disabled.result.instruction, /Background budget/);
    assert.equal(disabled.result.backgroundBudgetStage, undefined);
  }
  const enabled = await render(
    input('event', { previousBackgroundBudgetStage: 'near_limit' }),
    snapshot(0.1),
  );
  assert.match(enabled.result.instruction, /back to normal/);
});

test('injects the current-time tag after the prompt body without moving the memory prefix', async () => {
  const currentTime = '<current_time>2026-12-10 16:19 Thu</current_time>';
  const memory = {
    local: {
      source: 'local',
      items: [{ content: 'remembered detail', confidence: 0.9 }],
      partial: false,
    },
  };
  const result = await transformConversationPrompt(
    plugins,
    context,
    input('human'),
    pack,
    memory,
    undefined,
    currentTime,
  );
  const initial = result.instruction.slice(0, result.promptMemoryPrefix.initial);
  const continuation = result.continuation.slice(0, result.promptMemoryPrefix.continuation);
  assert.ok(result.promptMemoryPrefix.initial > 0);
  assert.ok(initial.startsWith('<system-reminder>'));
  assert.ok(continuation.startsWith('<system-reminder>'));
  assert.ok(!initial.includes(currentTime));
  assert.equal(result.instruction.split(currentTime).length - 1, 1);
  assert.equal(result.continuation.split(currentTime).length - 1, 1);
  assert.ok(result.instruction.indexOf(currentTime) > result.instruction.indexOf('full input'));
  assert.ok(result.continuation.indexOf(currentTime) > result.continuation.indexOf('next input'));

  const history = await transformConversationPrompt(
    plugins,
    context,
    input('human', { conversation: { conversationId: 'c', purpose: 'history' } }),
    pack,
    memory,
    undefined,
    currentTime,
  );
  assert.equal(history.nativeInstruction.split(currentTime).length - 1, 1);
  assert.ok(
    history.nativeInstruction.indexOf(currentTime) > history.nativeInstruction.indexOf('material'),
  );
  assert.ok(
    history.nativeInstruction
      .slice(0, history.promptMemoryPrefix.initial)
      .startsWith('<system-reminder>'),
  );
});
