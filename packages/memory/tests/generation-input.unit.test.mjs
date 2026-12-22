import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  createMemoryService,
  prepareMemoryBatches,
  memoryInputFromHistory,
} from '../dist/generation.js';
import { fingerprint } from '../dist/prepare.js';

const fixture = JSON.parse(
  await readFile(new URL('../../../tests/fixtures/memory/input.json', import.meta.url), 'utf8'),
);
const config = { model: 'fixture', contextWindow: 128000 };

test('without a wiki index, follow-ups only expose eligible Main messages from the scoped cache', async () => {
  const context = {
    scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
    principalId: 'a',
    requestId: 'r',
    traceId: 'r',
  };
  const sourceTime = '2026-12-01T10:00:00Z';
  const input = {
    conversationId: 'main',
    role: 'user',
    origin: 'session',
    preferenceEligible: true,
    sourceTime,
    receivedAt: '2026-12-01T10:05:00Z',
    text: 'Is there a talk on recursive self-improvement?',
  };
  const state = {
    attentionSources: [
      { ...input, sourceId: 'question' },
      { ...input, sourceId: 'side', conversationId: 'other' },
      { ...input, sourceId: 'goal', goalId: 'goal-1' },
      { ...input, sourceId: 'agent', role: 'assistant' },
      { ...input, sourceId: 'event', origin: 'event' },
      { ...input, sourceId: 'platform', origin: 'platform' },
      { ...input, sourceId: 'unknown', origin: undefined },
      { ...input, sourceId: 'card', preferenceEligible: false },
      { ...input, sourceId: 'legacy', preferenceEligible: undefined },
      { ...input, sourceId: 'retired' },
      { ...input, sourceId: 'withdrawn' },
    ],
    retiredPreferenceSources: ['retired'],
    retiredPreferenceEvidence: [fingerprint(['withdrawn', input.text])],
  };
  const storage = {
    transaction({ scope }, read) {
      return read({
        async get(collection, id) {
          assert.deepEqual([collection, id], ['memory-state', 'current']);
          return scope.agentId === 'pa' ? { value: state } : null;
        },
      });
    },
  };
  const memory = createMemoryService(storage, config);
  assert.deepEqual(await memory.recentFollowupSources(context, 'main'), [
    { sourceId: 'question', text: input.text, createdAt: sourceTime },
  ]);
  const otherAgent = { ...context, scope: { ...context.scope, agentId: 'other' } };
  assert.deepEqual(await memory.recentFollowupSources(otherAgent, 'main'), []);
});

test('organizer keeps single actions as observations without a suggested batch quota', async () => {
  const { batches } = await prepareMemoryBatches(fixture, config);
  const { systemPrompt } = batches[0].request;
  assert.doesNotMatch(systemPrompt, /先在心里比较整批材料|通常只需最值得复用|1–3 条/);
  assert.match(systemPrompt, /^# hi harness Memory Generation Agent/);
  assert.match(systemPrompt, /### observation[^#]*single actions/);
  assert.match(systemPrompt, /### user[^#]*User prefers eating dumplings/);
  assert.match(systemPrompt, /### reflection[^#]*care about health information/);
  const examples = JSON.parse(systemPrompt.split('```json')[1].split('```')[0]);
  assert.deepEqual(
    examples.map((op) => op.type),
    ['add', 'add', 'edit', 'delete'],
  );
  assert.equal(examples[1].memory_type, 'observation');
  assert.equal(examples[1].global, true);
  const { operationsSchema } = await import('../dist/generation-operations.js');
  assert.deepEqual(operationsSchema.parse(examples), examples);
  assert.equal(batches[0].request.outputSchema.items.anyOf[1].properties.type.const, 'delete');
  assert.match(systemPrompt, /User ate tomatoes today/);
  assert.match(systemPrompt, /User believes eating tomatoes daily is healthy/);
  assert.equal(batches[0].request.outputSchema.type, 'array');
  assert.match(systemPrompt, /Simultaneous-Truth Test/);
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

test('prepareMemoryBatches carries bounded read-only session context without changing batchId or batch sources', async () => {
  const { memoryGenerationPrompt } = await import('../dist/generation.js');
  const baseInput = structuredClone(fixture);
  const basePrepared = await prepareMemoryBatches(baseInput, config);

  const withContext = structuredClone(fixture);
  withContext.sessions[0].contextMessages = [
    {
      sourceId: 'prior:1',
      role: 'user',
      origin: 'session',
      preferenceEligible: true,
      sourceTime: '2026-11-11T09:00:00Z',
      receivedAt: '2026-11-11T09:00:00Z',
      timezone: 'Asia/Shanghai',
      text: '我们在推进北辰项目的上线排期。',
    },
    {
      sourceId: 'prior:2',
      role: 'assistant',
      origin: 'session',
      sourceTime: '2026-11-11T09:01:00Z',
      receivedAt: '2026-11-11T09:01:00Z',
      timezone: 'Asia/Shanghai',
      text: '收到，当前排期是下周三。',
    },
  ];
  const prepared = await prepareMemoryBatches(withContext, config);
  assert.equal(prepared.batches.length, basePrepared.batches.length);
  assert.equal(
    prepared.batches[0].batchId,
    basePrepared.batches[0].batchId,
    'optional read-only sessionContext must not alter batchId identity',
  );
  assert.equal(prepared.batches[0].request.sessionContext?.length, 2);
  assert.ok(
    prepared.batches[0].sources.every((s) => !s.sourceId.startsWith('prior:')),
    'contextMessages must not be included in citable batch.sources',
  );
  const prompt = memoryGenerationPrompt(prepared.batches[0].request);
  assert.match(prompt, /Read-only background: `session_context`/);
  const payload = JSON.parse(prompt.split('<input>\n')[1].split('\n</input>')[0]);
  assert.equal(payload.session_context.length, 2);
  assert.equal(payload.session_context[0].sourceId, 'prior:1');
});
