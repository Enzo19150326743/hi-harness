import { pairedStore, pairChunks } from './pair-chunks.mjs';
import { cpSync, existsSync } from 'node:fs';
import { createMemoryGenerationProjection } from '../../../dist/generation.js';
import assert from 'node:assert/strict';
import { selected, open, select, pathFor, model } from './fixture.mjs';
import { date, read, save, hash } from './common.mjs';
import { createChatMemoryAssessor } from '../../../../../apps/runtime-service/dist/bootstrap/memory/memory-recall-decision.js';
import { compileMemoryInjection } from '../../../../../apps/runtime-service/dist/bootstrap/memory/memory-context.js';
import { infer } from './inference.mjs';

function paths(res) {
  const source = new Map(
    res.originalItems.map((item) => [item.memoryId, item.source.conversationId]),
  );
  const hops = res.evidenceGroups.filter((g) => g.hops === 2);
  const cross = hops.filter((g) => {
    const sessions = g.evidence.map((e) => source.get(e.memoryId));
    assert(sessions.every(Boolean));
    return new Set(sessions).size > 1;
  });
  return { twoHop: hops.length, crossSession: cross.length };
}
// Mirror the foreground local request for an empty chat with no resident profile.
async function recall(db, projection, q, arm, control = false) {
  const query = Array.from(q.question.trim()).slice(0, 4096).join(''),
    now = date(q.question_date);
  const includeGraph = ['A', 'B'].includes(arm) ? false : 'stored';
  const search = async () => {
    const result = await db.store.recall(db.ctx, {
      query,
      mode: 'hybrid',
      includeGraph,
      filter: { excludeSourceKinds: ['original'] },
      topK: 5,
      rerank: false,
      maxContentChars: 4000,
      now,
    });
    const visible = await projection.filterForConversation(db.ctx, result.items, {
      conversationId: 'evaluation-query',
    });
    return { ...result, originalItems: result.items, items: visible.slice(0, 5) };
  };
  const res = await search();
  const timings = [];
  for (let i = 0; i < 3 && !control; i++) {
    const start = performance.now();
    const repeat = await search();
    timings.push(performance.now() - start);
    assert.deepEqual(repeat.items, res.items);
  }
  for (const lane of ['keyword', 'vector', 'graph'])
    assert.equal(
      res.channels[lane].state,
      lane === 'graph' && !includeGraph ? 'not_requested' : 'used',
    );
  const ms = Number(timings.sort((a, b) => a - b)[1]?.toFixed(2));
  const items = res.items.map((r) => ({
    memoryId: r.memoryId,
    title: r.title,
    confidence: r.confidence,
    revision: r.revision,
    headingPath: r.headingPath,
    sourceSpan: r.sourceSpan,
    content: r.content,
    occurredAt: (r.source.factOccurredAt ?? r.source.occurredAt)?.slice(0, 10),
  }));
  const key = hash(JSON.stringify([model, query, now, items, res.partial]));
  if (control === 'verify') {
    const old = read(pathFor(q, arm + '.json'));
    assert.equal(key, old.key);
    if (paired)
      assert.deepEqual(paths(res), { twoHop: old.twoHop, crossSession: old.crossSession });
    return key;
  }
  if (control) return key;
  save(pathFor(q, 'replay-' + arm + '.json'), { items, partial: res.partial, query, now, key });
  const targets = select(q)
    .filter((s) => s.isTarget)
    .map((s) => s.id);
  const ranks = targets.map((t) => res.items.findIndex((r) => r.source.conversationId === t) + 1);
  const stats = {
    arm,
    ms,
    key,
    ranks,
    count: items.length,
    graphCandidates: res.channels.graph.candidateCount ?? 0,
  };
  if (process.argv.includes('--freeze')) {
    const { twoHop, crossSession } = paths(res);
    save(pathFor(q, arm + '.json'), { ...stats, twoHop, crossSession });
    console.log('frozen', q.question_id, arm);
    return;
  }
  const path = pathFor(q, key + '-injection.json');
  if (!existsSync(path)) {
    assert(process.env.REPLAY_ONLY !== '1', 'Missing cached injection');
    const startJudge = performance.now();
    let meter,
      called = false,
      pending;
    const assess = createChatMemoryAssessor({
      selection: async () => 'codex-luna',
      runtimes: {
        list: () => [{ kind: 'codex', profileId: 'eval' }],
        nativeInferenceModels: async () => [{ source: 'native', id: model, provider: 'openai' }],
        complete: async (_, profile, input) => {
          called = true;
          assert.equal(input.model, model);
          pending = infer(input.prompt, input.model, input.signal);
          meter = await pending;
          return meter.text;
        },
      },
    });
    const injection = await compileMemoryInjection(db.ctx, {
      query,
      now,
      recalls: [{ source: 'pa', items, partial: res.partial }],
      assessor: { assess },
      useLocalRrfFallback: true,
    });
    save(path, {
      text: injection.text,
      selected: injection.recalledMemories.map((v) => v.path),
      fallback: injection.text.includes('rrf_fallback'),
      called,
      usage: meter?.usage,
      elapsed: Math.round(performance.now() - startJudge),
    });
    // Wait for a cancelled driver to dispose before starting another measurement.
    if (pending) await pending.catch(() => {});
  }
  const injected = read(path);
  const sources = new Map(res.items.map((r) => ['local/' + r.memoryId, r.source.conversationId]));
  const after = targets.map((t) => injected.selected.findIndex((k) => sources.get(k) === t) + 1);
  save(pathFor(q, arm + '.json'), {
    ...stats,
    after,
    selected: injected.selected.length,
  });
  console.log('recall', q.question_id, arm, ranks, after, injected.fallback);
}
const paired = process.argv.includes('--freeze');
const verify = process.argv.includes('--verify');
for (const q of selected()) {
  let baseline;
  assert(['raw', 'generated'].every((s) => existsSync(pathFor(q, s + '-done.json'))));
  const notes = await open(q, 'notes');
  try {
    const projection = createMemoryGenerationProjection(notes.manager, notes.store);
    assert.equal(await projection.residentMemorySnapshot(notes.ctx), undefined);
    for (const [source, arms] of [
      ['raw', ['A', 'C']],
      ['generated', ['B', 'D']],
      ['combined', ['E']],
    ]) {
      if (!verify && arms.every((a) => existsSync(pathFor(q, a + '.json')))) continue;
      if (source === 'combined' && !existsSync(pathFor(q, source)))
        cpSync(pathFor(q, 'raw'), pathFor(q, source), { recursive: true });
      if (!verify && paired && source === 'generated') pairedStore(q);
      if (!verify && source === 'combined') {
        const seed = await open(q, source);
        try {
          for (const doc of read(pathFor(q, 'notes.json')).docs)
            await seed.upsert({ ...doc, buildGraph: false });
          await seed.drain();
        } finally {
          await seed.close();
        }
        if (paired) pairChunks(q, 'generated', 'combined', 'generated:');
      }
      const db = await open(q, paired && source === 'generated' ? 'paired' : source);
      try {
        const state = await db.drain();
        assert.equal(state.embedding.state, 'ready');
        const graph = read(pathFor(q, (source === 'combined' ? 'raw' : source) + '-done.json'))
          .state.graph;
        assert.equal(state.graph.indexVersion, graph.indexVersion);
        assert.equal(state.graph.readyDocuments, graph.readyDocuments);
        if (source === 'generated') baseline = await recall(db, projection, q, 'B', true);
        if (source === 'combined')
          assert.equal(
            await recall(db, projection, q, 'B', true),
            baseline ?? read(pathFor(q, 'B.json')).key,
            'Non-graph baseline mismatch for ' + q.question_id,
          );
        if (verify) {
          for (const arm of arms) await recall(db, projection, q, arm, 'verify');
          console.log('checked', q.question_id, source);
          continue;
        }
        for (const arm of arms)
          if (!existsSync(pathFor(q, arm + '.json'))) await recall(db, projection, q, arm);
      } finally {
        await db.close();
      }
    }
  } finally {
    await notes.close();
  }
}
