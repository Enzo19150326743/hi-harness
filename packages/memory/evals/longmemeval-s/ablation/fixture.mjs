import { join } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { openSqliteStorage } from '../../../../../plugins/storage/sqlite/dist/index.js';
import {
  createMemoryService,
  createGraphExtractor,
  createEmbeddingProvider,
  parseMemoryConfiguration,
} from '../../../dist/index.js';
import { cases, date, hash, OUT, save, read, MODEL_DIR, model } from './common.mjs';
import { infer } from './inference.mjs';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
export { model };
export const pathFor = (q, name) => join(OUT, q.question_id + '-' + name);
export const context = (q) => ({
  scope: { tenantId: 'lme', accountId: q.question_id, agentId: 'eval' },
  requestId: 'eval',
  traceId: 'eval',
  principalId: 'eval',
});
export function select(q) {
  const rows = q.haystack_sessions.map((turns, i) => ({
    i,
    turns,
    time: date(q.haystack_dates[i]),
    isTarget: q.answer_session_ids.includes(q.haystack_session_ids[i]),
    text: turns.map((t) => t.role + ': ' + t.content).join('\n'),
  }));
  const targets = rows.filter((r) => r.isTarget);
  assert.equal(targets.length, q.answer_session_ids.length);
  const distractors = rows
    .filter((r) => !r.isTarget)
    .sort((a, b) => a.text.length - b.text.length || a.i - b.i)
    .slice(0, 2);
  assert.equal(distractors.length, 2);
  return [...targets, ...distractors]
    .sort((a, b) => a.i - b.i)
    .map((r) => ({ ...r, id: 's' + r.i }));
}
export const selected = () =>
  cases().filter((q) => !process.env.ONLY || process.env.ONLY.split(',').includes(q.question_id));
export async function graphCall(q, source, req) {
  const dir = pathFor(q, source + '-cache');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, hash(model + '\n' + req.prompt) + '.json');
  if (!existsSync(file)) {
    assert(process.env.REPLAY_ONLY !== '1', 'Uncached graph request');
    const response = await infer(req.prompt, model, req.signal);
    save(file, response);
  }
  return read(file).text;
}
export async function open(q, source) {
  const ctx = context(q);
  const manager = await openSqliteStorage({ dataRoot: pathFor(q, source) });
  const cfg = {
    provider: 'local-onnx',
    model: 'Xenova/multilingual-e5-small',
    artifactPath: MODEL_DIR,
    dtype: 'q8',
    dimensions: 384,
  };
  const config = parseMemoryConfiguration(
    {
      enabled: true,
      embedding: cfg,
      graph: ['base', 'notes'].includes(source)
        ? { enabled: false }
        : { enabled: true, maxHops: 2, llm: { provider: 'model-settings' } },
    },
    OUT,
  );
  const graph = config.graph.llm
    ? createGraphExtractor(config.graph.llm, { complete: (_, req) => graphCall(q, source, req) })
    : undefined;
  const embedding = await createEmbeddingProvider(cfg);
  const store = await createMemoryService({
    storage: manager.memory.documents,
    config,
    embedding,
    graph,
  });
  async function drain() {
    for (;;) {
      const state = await store.status(ctx);
      if (!state.jobs.pending && !state.jobs.processing) return state;
      await sleep(500);
    }
  }
  async function upsert(doc) {
    const old = await store.get(ctx, doc.memoryId);
    if (old) {
      assert.equal(old.content, doc.content);
      return;
    }
    await store.upsert(ctx, {
      ...doc,
      expectedRevision: null,
      operationId: 'write-' + doc.memoryId,
    });
  }
  async function raw() {
    for (const s of select(q))
      await upsert({
        memoryId: s.id,
        format: 'text',
        title: 'Session ' + s.id + ' (' + s.time + ')',
        content: s.text,
        source: { kind: 'lme_session', id: s.id, occurredAt: s.time, conversationId: s.id },
        buildGraph: source === 'raw',
      });
  }
  return {
    store,
    manager,
    ctx,
    drain,
    upsert,
    raw,
    close: async () => {
      await store.close();
      await manager.close();
    },
  };
}
