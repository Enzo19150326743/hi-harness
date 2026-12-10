import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rows, qs, hash, read, save } from './common.mjs';
import { chunks } from './chunks.mjs';
import { batches } from './batches.mjs';

function restore(path, value) {
  if (fs.existsSync(path))
    assert.deepEqual(read(path), value, 'Use a fresh local directory for frozen replay');
  else save(path, value);
}
const frozen = read('admitted.json');
const events = rows.filter((r) => r.kind === 'event');
assert.equal(hash(events), frozen.source);
const allow = new Set(frozen.record);
const decisions = Object.fromEntries(
  events.map((r) => [r.id, allow.has(r.id) ? 'record' : 'trash']),
);
assert.equal(hash(Object.values(decisions)), frozen.labels);
restore('local/decisions.json', { source: frozen.source, decisions });
const results = read('raw-results.json');
for (const q of qs) {
  const { coarse, ranking, rankTokens, history, inputHash } = results[q.id];
  const ranked = ranking.map((id) => chunks[id]);
  assert(ranked.every((x) => x.time < q.before));
  assert.equal(
    hash({
      question: q.text,
      asOf: q.before,
      userIndex: '',
      history: history.map((id) => chunks[id]),
      memories: [],
    }),
    inputHash,
  );
  restore('local/raw-' + q.id + '.json', {
    before: q.before,
    coarse,
    ranking,
    history: ranked,
    input: rankTokens[0],
    output: rankTokens[1],
  });
}
const plan = batches();
console.log(
  'Verified frozen replay',
  events.length,
  allow.size,
  plan.flatMap((p) => p.groups).length,
  qs.length,
);
