import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { prepareMemoryBatches, memoryInputFromHistory } from '../dist/generation.js';

const fixture = JSON.parse(
  await readFile(new URL('../../../tests/fixtures/memory/input.json', import.meta.url), 'utf8'),
);
const config = { model: 'fixture', contextWindow: 128000 };

test('organizer keeps single actions as observations without a suggested batch quota', async () => {
  const { batches } = await prepareMemoryBatches(fixture, config);
  const { systemPrompt } = batches[0].request;
  assert.doesNotMatch(systemPrompt, /先在心里比较整批材料|通常只需最值得复用|1–3 条/);
  assert.match(systemPrompt, /^# hi harness 记忆生成 Agent/);
  assert.match(systemPrompt, /### observation[^#]*单次行为/);
  assert.match(systemPrompt, /### user[^#]*关注方向[^#]*用户偏好吃水饺/);
  assert.match(systemPrompt, /### reflection[^#]*用户可能比较关注健康信息/);
  const examples = JSON.parse(systemPrompt.split('```json')[1].split('```')[0]);
  assert.deepEqual(
    examples.map((op) => op.type),
    ['add', 'edit', 'delete'],
  );
  const { operationsSchema } = await import('../dist/generation-operations.js');
  assert.deepEqual(operationsSchema.parse(examples), examples);
  assert.equal(batches[0].request.outputSchema.items.anyOf[1].properties.type.const, 'delete');
  assert.match(systemPrompt, /用户今天吃了西红柿/);
  assert.match(systemPrompt, /用户认为吃西红柿对身体好/);
  assert.equal(batches[0].request.outputSchema.type, 'array');
  assert.doesNotMatch(systemPrompt, /同一主题合并/);
});

test('budgets split long sources without dropping Unicode, dates or short corrections', async () => {
  const input = structuredClone(fixture);
  input.events[0].text = '2026-11-12 😀 不要删除。'.repeat(9000);
  const contextWindow = 56_000;
  const { batches } = await prepareMemoryBatches(input, { ...config, contextWindow });
  assert.ok(batches.length > 1);
  assert.ok(
    batches.every(
      (b) =>
        b.inputTokenUpperBound <= contextWindow - 8192 - 1024 && b.inputTokenUpperBound < 100000,
    ),
  );
  const fragments = batches.flatMap((b) => b.sources).filter((s) => s.sourceId === 'event:meeting');
  assert.equal(fragments.map((s) => s.text).join(''), input.events[0].text);
  assert.ok(batches.flatMap((b) => b.sources).some((s) => s.text === '取消了，改成下周一。'));
});

test('only exact source duplicates and empty content are removed, conflicting IDs fail', async () => {
  const input = structuredClone(fixture);
  input.events.push(structuredClone(input.events[0]));
  input.events.push({ ...input.events[0], sourceId: 'empty', text: '  ' });
  const prepared = await prepareMemoryBatches(input, config);
  assert.equal(prepared.filtered, 2);
  input.events[1].text = '不同内容';
  await assert.rejects(prepareMemoryBatches(input, config), /conflicting_source_id/);
  const largeEnvironment = structuredClone(fixture);
  largeEnvironment.environment.user = '背景'.repeat(40000);
  await assert.rejects(
    prepareMemoryBatches(largeEnvironment, { ...config, contextWindow: 40000 }),
    /environment_exceeds_budget/,
  );
});

test('public history conversion preserves unknown outcomes and refuses partial snapshots', () => {
  const snapshot = {
    cursor: '1',
    conversations: [{ conversationId: 'c' }],
    messages: [
      {
        messageId: 'm',
        conversationId: 'c',
        seq: 1,
        role: 'assistant',
        text: '完成了',
        createdAt: fixture.environment.now,
        originRunId: 'r',
      },
    ],
    turns: [{ runId: 'r', state: 'failed', outcomeUnconfirmed: true }],
  };
  assert.equal(
    memoryInputFromHistory(fixture.environment, [], snapshot).sessions[0].messages[0].outcome,
    'unknown',
  );
  assert.throws(
    () => memoryInputFromHistory(fixture.environment, [], { ...snapshot, hasEarlier: true }),
    /incomplete_history/,
  );
});
