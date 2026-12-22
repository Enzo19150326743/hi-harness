import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPromptService } from '@hi-harness/prompts';
import { promptManifest } from '../../../packages/prompts/dist/manifest.js';
import { delegationSupport } from '../dist/bootstrap/delegation-support.js';

const prompts = createPromptService();
const parentTurnRule =
  /Only end the parent turn with work outstanding if the host explicitly guarantees that the result will reach and wake the conversation\. Otherwise, collect the result before ending the turn\./;

async function guidance(kind, reportsChildSessions) {
  return (
    await prompts.render({
      id: 'runtime.delegation-support',
      version: '1.2.0',
      variables: { support: delegationSupport(kind, reportsChildSessions) },
    })
  ).text;
}

test('runtime delegation guidance reports only confirmed wake-up capabilities', async () => {
  const versions = promptManifest.filter((entry) => entry.id === 'runtime.delegation-support');
  assert.deepEqual(
    versions.map((entry) => entry.version),
    ['1.2.0'],
  );
  const codex = await guidance('codex', false);
  assert.match(
    codex,
    /Codex persists subtask completion results, delivers them back to the owning conversation and wakes that conversation/,
  );
  assert.match(codex, parentTurnRule);
  const openCode = await guidance('opencode', true);
  assert.match(
    openCode,
    /OpenCode reports native subtask results to the owning conversation when the CLI advertises child session updates/,
  );
  assert.match(openCode, parentTurnRule);
});

test('runtimes without a wake-up guarantee keep the shared rule and do not discourage delegation', async () => {
  for (const [kind, reportsChildSessions] of [
    ['antigravity', false],
    ['claude-code', false],
    ['pi', false],
    ['dsh', false],
    ['openclaw', false],
    ['gemini', false],
    ['opencode', false],
    [undefined, false],
  ]) {
    const text = await guidance(kind, reportsChildSessions);
    assert.match(
      text,
      /does not guarantee that native subtask results reach the conversation after the parent turn ends/,
    );
    assert.match(
      text,
      /Delegate only if a subagent tool is available this turn and permissions allow it\./,
    );
    assert.match(text, parentTurnRule);
    assert.doesNotMatch(text, /do not end the parent turn expecting/);
    assert.doesNotMatch(text, /Codex persists|OpenCode reports/);
  }
});

test('the scheduled task reminder separates delegation from ending the parent turn', async () => {
  const versions = promptManifest
    .filter((entry) => entry.id === 'conversation.task-due')
    .map((entry) => entry.version);
  assert.ok(versions.includes('1.8.0'), versions.join(', '));
  assert.ok(!versions.includes('1.7.0'), 'superseded English template is removed');
  const text = (
    await prompts.render({
      id: 'conversation.task-due',
      version: '1.8.0',
      variables: {
        tasks: '- [task-1] Investigate the regression (Agent)',
        handoff: 'When the user needs a reminder, deliver it here.',
      },
    })
  ).text;
  assert.match(
    text,
    /Delegate independent, time-consuming work when a subagent tool is available this turn and permissions allow it\./,
  );
  assert.match(text, parentTurnRule);
  assert.doesNotMatch(text, /only when this turn supports an asynchronous result/);
});
