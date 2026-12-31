import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createChatMemoryAssessor } from '../../../../../apps/runtime-service/dist/bootstrap/memory/memory-recall-decision.js';
import { compileMemoryInjection } from '../../../../../apps/runtime-service/dist/bootstrap/memory/memory-context.js';
import { workers, model, read, save, hash } from './common.mjs';
import { context, pathFor, select, selected } from './fixture.mjs';
import { infer } from './inference.mjs';

// Ask the production compiler for its exact candidate payload. Run inference outside
// the foreground timer, then return the completed decision to the same compiler.
async function complete(q, { query, now, items, partial }) {
  const ctx = context(q);
  const compile = (assess) =>
    compileMemoryInjection(ctx, {
      query,
      now,
      recalls: [{ source: 'pa', items, partial }],
      assessor: { assess },
      useLocalRrfFallback: true,
    });
  const start = performance.now();
  let captured, usage;
  await compile(async (_, input) => {
    captured = input;
    return input.candidates.map(({ id }) => ({ id, relevant: false }));
  });
  assert(captured);
  const assess = createChatMemoryAssessor({
    selection: async () => 'codex-luna',
    runtimes: {
      list: () => [{ kind: 'codex', profileId: 'eval' }],
      nativeInferenceModels: async () => [{ source: 'native', id: model, provider: 'openai' }],
      complete: async (_, profile, input) => {
        assert.equal(input.model, model);
        const result = await infer(input.prompt, model, input.signal);
        usage = result.usage;
        return result.text;
      },
    },
  });
  const answers = await assess(ctx, captured, AbortSignal.timeout(120000));
  assert(usage);
  assert.deepEqual(
    answers.map((x) => x.id),
    captured.candidates.map((x) => x.id),
  );
  let same = false;
  const injection = await compile(async (_, input) => {
    same = JSON.stringify(captured) === JSON.stringify(input);
    return answers;
  });
  assert(
    same &&
      !injection.text.includes('rrf_fallback') &&
      !injection.text.includes('memory_relevance_unavailable'),
  );
  return {
    text: injection.text,
    selected: injection.recalledMemories.map((v) => v.path),
    called: true,
    fallback: false,
    usage,
    elapsed: Math.round(performance.now() - start),
  };
}
const fresh = process.argv.includes('--fresh');
const inputs = selected().map((q) =>
  [...'ABCDE'].map((arm) => {
    const row = read(pathFor(q, arm + '.json'));
    const payload = read(pathFor(q, 'replay-' + arm + '.json'));
    const { query, now, items, partial } = payload;
    assert.equal(hash(JSON.stringify([model, query, now, items, partial])), row.key);
    return { q, row, payload };
  }),
);
await workers(
  inputs.map((group) => async () => {
    for (const { q, row, payload } of group) {
      const old = fresh ? null : read(pathFor(q, row.key + '-injection.json'));
      const path = pathFor(q, 'aligned-' + row.key + '-injection.json');
      if (!existsSync(path)) {
        if (!old || old.fallback) assert(process.env.REPLAY_ONLY !== '1');
        const next = !old || old.fallback ? await complete(q, payload) : old;
        assert(next.called && next.usage && !next.fallback);
        save(path, next);
        console.log(!old || old.fallback ? 'completed' : 'retained', q.question_id, next.elapsed);
      }
      const data = read(path);
      assert(data.called && data.usage && !data.fallback);
      const notes = read(pathFor(q, 'notes.json')).docs;
      const sources = new Map(notes.map((d) => [d.memoryId, d.source.conversationId]));
      const after = select(q)
        .filter((s) => s.isTarget)
        .map(
          (t) =>
            data.selected.findIndex((k) => {
              const id = k.slice('local/'.length);
              return (sources.get(id) ?? id) === t.id;
            }) + 1,
        );
      if (old && !old.fallback) assert.deepEqual(after, row.after);
      save(pathFor(q, 'aligned-' + row.arm + '.json'), {
        ...row,
        after,
        selected: data.selected.length,
      });
    }
  }),
  Number(process.env.WORKERS || 1),
);
