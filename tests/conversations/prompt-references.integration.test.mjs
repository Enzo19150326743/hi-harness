import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultScheduleText } from '../../apps/runtime-service/dist/bootstrap/schedules/default-schedule-text.js';
import { createPromptService } from '../../packages/prompts/dist/index.js';
import { promptManifest } from '../../packages/prompts/dist/manifest.js';
import { readSkillFile } from '../../packages/skills/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

const prompts = createPromptService();

async function render(id) {
  const entries = promptManifest.filter((entry) => entry.id === id);
  assert.equal(entries.length, 1, `Expected one active template for ${id}`);
  return (await prompts.render({ id, version: entries[0].version, variables: {} })).text;
}

test('Main and Goal can resolve numbered sections in their own prompt', async () => {
  const shared = await Promise.all(
    ['conversation.system', 'runtime.artifacts', 'runtime.goals'].map(render),
  );
  for (const role of ['main', 'goal']) {
    const rules = await render(`conversation.${role}-rules`);
    const text = [...shared, rules].join('\n');
    const sections = new Set(Array.from(text.matchAll(/^#{1,6} (\d+(?:\.\d+)*)\s/gm), (m) => m[1]));
    for (const [, number] of text.matchAll(/§(\d+(?:\.\d+)*)/g)) {
      assert.ok(sections.has(number), `${role} references missing section ${number}`);
    }
  }
});

test('the English instructions point to the intended sections of the installed hh-goal skill', async () => {
  const workspace = await testDirectory('hh-prompt-sections-');
  const instructions = [
    await render('conversation.system'),
    await defaultScheduleText('dailyReview', 'en', 'session', {
      goalId: 'goal',
      workspace,
    }),
  ].join('\n');
  const references = [
    ...instructions.matchAll(/\(([^()\n]*\p{Script=Han}[^()\n]*)\) in hh-goal\/([\w/-]+\.md)/gu),
  ];
  assert.deepEqual(
    new Set(references.map(([, heading]) => heading)),
    new Set([
      '在原任务上等待确认',
      '发现新的本人待办',
      '克制地建 Task',
      '1.4 负责会话如何处理巡检结果',
      '每日复盘',
    ]),
  );
  for (const [, heading, path] of references) {
    const content = await readSkillFile(workspace, 'hh-goal', path, { source: 'builtin' });
    const headings = Array.from(content.matchAll(/^#{1,6} (.+)$/gm), (match) => match[1]);
    assert.equal(headings.filter((text) => text === heading).length, 1, `${path}: ${heading}`);
  }
});

test('restricted conversation templates omit instructions for the unavailable output tool', async () => {
  for (const id of [
    'conversation.system',
    'conversation.main-rules',
    'conversation.goal-rules',
    'runtime.goals',
    'runtime.artifacts',
  ]) {
    const entry = promptManifest.find((template) => template.id === id);
    const { text } = await prompts.render({
      id,
      version: entry.version,
      variables: {},
      requestOutputAvailable: false,
    });
    assert.doesNotMatch(text, /request_output/, id);
  }
});

test('restricted follow-up instructions preserve the contents of a user draft', async () => {
  const draft = JSON.stringify([{ description: 'The user mentioned request_output.' }]);
  const input = { id: 'goal.followup', version: '1.8.0', variables: { drafts: draft } };
  const normal = await prompts.render(input);
  const restricted = await prompts.render({ ...input, requestOutputAvailable: false });
  assert.match(normal.text, /Use request_output for findings/);
  assert.ok(restricted.text.includes(draft));
  assert.doesNotMatch(
    restricted.text.replace(draft, ''),
    /request_output|content.type=questionnaire/,
  );
  assert.match(restricted.text, /receiving an explicit affirmative response/);
});
