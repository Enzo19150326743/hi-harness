import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { read, OUT, ids } from './common.mjs';
const file = (name) => new URL(name, import.meta.url);
const base = readFileSync(file('observations.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const arms = [...'ABCDE'];
function pack({ id, arms: old }) {
  const get = (name) => read(join(OUT, id + '-' + name + '.json'));
  const { grades, judge } = get('joint-aligned-grades');
  const paired = {};
  for (const arm of arms) {
    const row = get('aligned-' + arm);
    const next = get('aligned-' + row.key + '-injection');
    const before = grades[arm],
      after = grades['aligned-' + arm];
    assert.equal(before.rankKey, row.key);
    assert.equal(after.rankKey, row.key);
    assert.equal(before.reader.key, old[arm].reader.key);
    assert(next.called && !next.fallback && next.usage);
    paired[arm] = {
      key: row.key,
      before: before.correct,
      beforePosition: before.position,
      correct: after.correct,
      position: after.position,
      reader: after.reader.key,
      after: row.after,
      selected: row.selected,
      ms: next.elapsed,
      input: next.usage.inputTokens,
      cached: next.usage.cachedInputTokens,
      output: next.usage.outputTokens,
    };
  }
  return { id, paired, judge };
}
const data = file('aligned.jsonl');
if (process.argv.includes('--pack'))
  writeFileSync(data, base.map((r) => JSON.stringify(pack(r))).join('\n') + '\n');
const rows = readFileSync(data, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
for (const list of [base, rows])
  assert.deepEqual(
    list.map((r) => r.id),
    ids,
  );
const distinct = new Map();
let changes = 0;
for (const [i, { paired }] of rows.entries()) {
  const answers = new Map();
  for (const arm of arms) {
    const a = paired[arm],
      b = base[i].arms[arm];
    assert.equal(a.key, b.assessment.key);
    assert.equal(a.after.length, base[i].targets);
    assert(
      a.after.every(
        (n, j) => Number.isInteger(n) && n >= 0 && n <= a.selected && (!n || b.ranks[j] > 0),
      ),
    );
    assert(a.selected <= b.count && a.input >= a.cached && a.output > 0 && a.ms > 0);
    for (const [pos, verdict] of [
      [a.position, a.correct],
      [a.beforePosition, a.before],
    ]) {
      assert.equal(typeof verdict, 'boolean');
      if (answers.has(pos)) assert.equal(answers.get(pos), verdict);
      answers.set(pos, verdict);
    }
    if (a.before !== b.correct) changes++;
    if (!b.assessment.fallback) {
      assert.equal(a.reader, b.reader.key);
      assert.deepEqual(a.after, b.after);
      assert.equal(a.ms, b.assessment.ms);
    }
    if (a.reader === b.reader.key) assert.equal(a.position, a.beforePosition);
    if (distinct.has(a.key)) assert.deepEqual(distinct.get(a.key), a);
    distinct.set(a.key, a);
  }
}
const values = [...distinct.values()];
const sum = (xs, fn) => xs.reduce((n, x) => n + Number(fn(x)), 0);
const count = (a, fn) => sum(rows, (r) => fn(r.paired[a]));
const median = (xs) => {
  const v = xs.toSorted((a, b) => a - b);
  return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2;
};
const replaced = new Set(
  base.flatMap((r) =>
    Object.values(r.arms)
      .filter((x) => x.assessment.fallback)
      .map((x) => x.assessment.key),
  ),
);
const times = [...replaced].map((k) => distinct.get(k).ms);
const lines = [
  '# Luna with completed assessments',
  '',
  `All ${values.length} distinct inputs received a decision. Reused ${values.length - times.length} previous successes and replaced ${times.length} fallbacks. The completed set used ${sum(values, (x) => x.input)} input tokens (including ${sum(values, (x) => x.cached)} cached) and ${sum(values, (x) => x.output)} output tokens. This excludes aborted attempts.\n`,
  `New assessment times in ms (min / median / max) were ${times.length ? [Math.min(...times), median(times), Math.max(...times)].join(' / ') : 'unavailable'}. These are fresh calls for previously timed-out inputs. They cannot recover the original requests' completion times.\n`,
  `Both policies share one blind grading pass per question. Compared with the published five-second run, ${changes} of 100 original verdicts changed under joint grading. Coverage means all reference sessions are represented. See [protocol](README.md).\n`,
];
function table(head, body) {
  for (const row of [head, head.map(() => '---'), ...body])
    lines.push('| ' + row.join(' | ') + ' |');
  lines.push('');
}
table(
  [
    'Arm',
    'Injected at 5 s',
    'Injected completed',
    'Correct at 5 s',
    'Correct completed',
    'Multi-session correct / 3',
    'Median injection ms',
    'Mean input',
  ],
  arms.map((a) => [
    a,
    sum(base, (r) => r.arms[a].after.every(Boolean)),
    count(a, (x) => x.after.every(Boolean)),
    count(a, (x) => x.before),
    count(a, (x) => x.correct),
    sum(rows, (r) => base[ids.indexOf(r.id)].targets > 1 && r.paired[a].correct),
    median(rows.map((r) => r.paired[a].ms)),
    Math.round(count(a, (x) => x.input) / rows.length),
  ]),
);
const names = (xs) => xs.map((x) => x.id).join(', ') || '–';
table(
  ['Completed comparison', 'Gains', 'Losses', 'Net'],
  ['AB', 'AC', 'BD', 'BE', 'CE', 'DE', 'AE'].map(([a, b]) => {
    const wins = rows.filter((r) => !r.paired[a].correct && r.paired[b].correct);
    const losses = rows.filter((r) => r.paired[a].correct && !r.paired[b].correct);
    return [a + ' → ' + b, names(wins), names(losses), wins.length - losses.length];
  }),
);
lines.push(
  'Only questions with at least one original fallback are shown below. Each cell gives answer correctness at five seconds and after completion. A dagger marks a replaced fallback.\n',
);
table(
  ['Question', ...arms],
  rows
    .filter((r) => Object.values(r.paired).some((x) => replaced.has(x.key)))
    .map((r) => [
      r.id,
      ...arms.map((a) => {
        const x = r.paired[a];
        return Number(x.before) + ' → ' + Number(x.correct) + (replaced.has(x.key) ? '†' : '');
      }),
    ]),
);
const report = lines.join('\n');
if (process.argv.includes('--check')) {
  const normalize = (text) => text.replace(/ +/g, ' ').replace(/-{3,}/g, '---');
  assert.equal(normalize(readFileSync(file('ALIGNED.md'), 'utf8')), normalize(report));
} else writeFileSync(file('ALIGNED.md'), report);
console.log('Verified', rows.length, 'questions and', distinct.size, 'assessments');
