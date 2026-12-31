import { snapshot } from './snapshot.mjs';
import { writeFileSync } from 'node:fs';
import { cases, read } from './common.mjs';
import { pathFor } from './fixture.mjs';
import assert from 'node:assert/strict';
function pack(q) {
  const get = (s) => read(pathFor(q, s + '.json'));
  const { grades, judge } = get('grades');
  const arms = {};
  for (const arm of 'ABCDE') {
    const { arm: label, key, ...run } = get(arm);
    const { rankKey, ...grade } = grades[arm];
    assert.equal(label, arm);
    assert.equal(key, rankKey);
    const { usage, called, fallback, elapsed } = get(key + '-injection');
    arms[arm] = {
      ...run,
      ...grade,
      assessment: {
        key,
        called,
        fallback,
        ms: elapsed,
        input: usage?.inputTokens ?? null,
        cached: usage?.cachedInputTokens ?? null,
        output: usage?.outputTokens ?? null,
      },
    };
  }
  return { ...snapshot(q), arms, judge };
}
const rows = cases().map(pack);
writeFileSync(
  new URL('observations.jsonl', import.meta.url),
  rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
);
