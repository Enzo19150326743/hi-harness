import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMemoryService } from '../../packages/memory/dist/generation.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import {
  adjudication,
  candidate,
  emptyMemoryBatch,
  explicit,
  memoryInput,
  userEvidence,
} from '../support/automatic-preference.mjs';

const context = {
  scope: { tenantId: 'local', accountId: 'profile-owner', agentId: 'agent' },
  principalId: 'profile-owner',
  requestId: 'test',
  traceId: 'test',
};

async function fixture(t, { wiki = false, localEmbedding = false, batchPatch } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hh-automatic-preference-'));
  const userFile = join(root, 'USER.md');
  await writeFile(userFile, '# 用户画像\n人工资料保留。\n');
  const storage = await openSqliteStorage({ dataRoot: root });
  t.after(async () => {
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  let plan;
  const model = {
    model: 'fixture',
    contextWindow: 100_000,
    async generate(_context, request) {
      if (request.adjudication) return adjudication(plan.assessment, plan.adjudicationPatch);
      const memories = plan.assessment
        ? [candidate(plan.evidence, plan.content, plan.certainty)]
        : [];
      const extra = batchPatch?.(request, plan);
      return { output: { ...emptyMemoryBatch, memories, ...extra } };
    },
  };
  const wikiDir = join(root, 'wiki');
  const options = { userFile, localEmbedding, ...(wiki ? { wikiDir } : {}) };
  const memory = createMemoryService(storage, model, options);
  async function generate(sources, assessment, input = {}) {
    plan = {
      assessment,
      evidence: input.evidence ?? sources,
      content: input.content ?? assessment?.quote ?? sources.at(-1).text,
      certainty: input.certainty,
      adjudicationPatch: input.adjudicationPatch,
    };
    return (input.service ?? memory).generate(context, memoryInput(sources));
  }
  async function remember(text, messageId, input = {}) {
    const source = userEvidence(messageId, text, input.sourcePatch);
    const target = input.service ?? memory;
    await generate([source], explicit(source, input.scope, input.label, input.quote), input);
    const index = await storage.transaction(context, (tx) =>
      tx.get('memory-sources', source.sourceId),
    );
    return index ? target.get(context, index.value.memoryIds[0]) : undefined;
  }
  return { memory, root, userFile, wikiDir, storage, model, remember, generate };
}

test('forgotten preferences stay gone when older messages arrive after deletion', async (t) => {
  const { memory, remember } = await fixture(t);
  const text = '以后汇报先给结论。';
  const scope = { scope: 'task', label: '汇报' };
  const old = await remember(text, 'before-removal', scope);
  await memory.remove(context, old.memoryId, old.revision);
  assert.equal(
    await remember(text, 'late-history', {
      ...scope,
      sourcePatch: { sourceTime: '2026-11-20T11:00:00+08:00' },
    }),
    undefined,
  );
  assert.deepEqual(await memory.scopedPreferences(context, '帮我写汇报'), []);
  const renewed = await remember(text, 'fresh-user', {
    ...scope,
    sourcePatch: { sourceTime: new Date(Date.now() + 1000).toISOString() },
  });
  assert.ok(renewed);
  assert.notEqual(renewed.memoryId, old.memoryId);
});

test('an older edit cannot replace a newer Wiki or recreate a forgotten Wiki', async (t) => {
  const { memory, userFile, wikiDir, storage, model, remember } = await fixture(t, {
    wiki: true,
  });
  const prior = await remember('以后所有任务先给结论。', 'initial');
  const file = join(wikiDir, prior.memoryId.replaceAll(':', '-') + '.md');
  async function interleave(expected, currentText, later) {
    let committed;
    const paused = new Promise((resolve) => {
      committed = resolve;
    });
    let resume;
    const barrier = new Promise((resolve) => {
      resume = resolve;
    });
    const delayed = createMemoryService(
      {
        ...storage,
        async transaction(ctx, work) {
          const result = await storage.transaction(ctx, work);
          if (result?.changed && result.value?.memoryId === prior.memoryId) {
            committed(result.revision);
            await barrier;
          }
          return result;
        },
      },
      model,
      { userFile, wikiDir },
    );
    const pending = delayed.update(context, prior.memoryId, expected, { content: currentText });
    try {
      return await later(await paused);
    } finally {
      resume();
      await pending;
    }
  }
  const latest = await interleave(prior.revision, '以后汇报先写背景。', (revision) =>
    memory.update(context, prior.memoryId, revision, { content: '以后汇报先写风险。' }),
  );
  assert.match(await readFile(file, 'utf8'), /先写风险/);
  await interleave(latest.revision, '以后汇报先写过程。', (revision) =>
    memory.remove(context, prior.memoryId, revision),
  );
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
  await assert.rejects(memory.get(context, prior.memoryId), { code: 'not_found' });
});

test('legacy goal preferences need corroboration before entering USER.md', async (t) => {
  const { userFile, remember } = await fixture(t, { wiki: true });
  const saved = await remember('以后所有任务先给结论。', 'goal-msg-1', {
    sourcePatch: { conversationId: 'goal-conv-1', goalId: 'goal-1' },
  });
  assert.ok(saved);
  assert.equal(saved.preferenceScope, 'situational');
  assert.doesNotMatch(await readFile(userFile, 'utf8'), /先给结论/);
  const confirmed = await remember('以后所有任务先给结论！', 'goal-msg-2');
  assert.equal(confirmed.memoryId, saved.memoryId);
  assert.equal(confirmed.preferenceScope, 'general');
  assert.match(await readFile(userFile, 'utf8'), /先给结论/);
});

test('explicit correction replaces a pending general preference without promoting it', async (t) => {
  const { memory, userFile, remember } = await fixture(t, { wiki: true });
  const initial = await remember('默认用中文回复。', 'pending-corr-1', {
    sourcePatch: { sourceTime: '2026-12-07T09:00:00.000Z' },
  });
  assert.ok(initial);
  assert.equal(initial.preferenceScope, 'situational');
  assert.doesNotMatch(await readFile(userFile, 'utf8'), /中文回复/);

  const corrected = await remember('把默认语言改为默认用英文回复。', 'pending-corr-2', {
    quote: '默认用英文回复。',
    sourcePatch: { sourceTime: '2026-12-07T10:00:00.000Z' },
  });
  assert.ok(corrected);
  assert.equal(corrected.memoryId, initial.memoryId);
  assert.match(corrected.content, /英文/);
  assert.doesNotMatch(corrected.content, /中文/);
  assert.equal(corrected.preferenceScope, 'situational');
  assert.doesNotMatch(await readFile(userFile, 'utf8'), /英文/);
  const stored = await memory.get(context, initial.memoryId);
  assert.match(stored.content, /英文/);
  assert.doesNotMatch(stored.content, /中文/);
  assert.equal(stored.preferenceScope, 'situational');
});
