import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { cases, OUT, read, hash } from './common.mjs';
import { pathFor } from './fixture.mjs';
import { snapshot } from './snapshot.mjs';
const votes = read(join(OUT, 'votes.json'));
const prompts = read(join(OUT, 'prompts.json'));
const rows = cases().map((q) => {
  const get = (name) => read(pathFor(q, name + '.json'));
  const meta = snapshot(q, process.env.LME_HOLDOUT === '1' || existsSync(pathFor(q, 'paired')));
  const arms = {};
  for (const arm of 'ZNABCDE') {
    const { key, answer } = get('labels')[arm];
    const response = get('response-' + arm);
    assert.equal(answer, hash(response.data));
    assert.equal(hash(prompts[key]), key);
    assert(votes[key]);
    const item = (arms[arm] = { answer, judge: key, votes: votes[key], reader: response.key });
    if ('ZN'.includes(arm)) continue;
    const {
      arm: label,
      key: rankKey,
      ms,
      ranks,
      count,
      graphCandidates,
      after,
      selected,
      twoHop,
      crossSession,
    } = get('aligned-' + arm);
    assert.equal(label, arm);
    assert.equal(rankKey, response.rankKey);
    const { elapsed, usage, called, fallback } = get('aligned-' + rankKey + '-injection');
    assert(called && usage && !fallback);
    const replay = get('replay-' + arm);
    assert.equal(rankKey, replay.key);
    const paths = replay.paths?.filter((p) => p.hops === 2);
    Object.assign(item, {
      rankKey,
      ms,
      ranks,
      count,
      graphCandidates,
      after,
      selected,
      twoHop: twoHop ?? paths.length,
      crossSession:
        crossSession ?? paths.filter((p) => new Set(p.sessions.filter(Boolean)).size > 1).length,
      assessment: {
        ms: elapsed,
        input: usage.inputTokens,
        cached: usage.cachedInputTokens ?? 0,
        output: usage.outputTokens,
      },
    });
  }
  return { ...meta, arms };
});
writeFileSync(join(OUT, 'scores.jsonl'), rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
