import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { ids } from './common.mjs';

const file = (name) => new URL(name, import.meta.url);
const rows = readFileSync(file('observations.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s));
const sum = (items, fn) => items.reduce((n, x) => n + Number(fn(x)), 0);
const total = (fn) => sum(rows, fn);
const count = (arm, fn, subset = rows) => sum(subset, (r) => fn(r.arms[arm]));
const med = (values) => {
  const a = values.toSorted((x, y) => x - y);
  return Number(((a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2).toFixed(2));
};
const arms = [...'ABCDE'];
const before = (a) => a.ranks.every(Boolean);
const after = (a) => a.after.every(Boolean);
const hasNotes = rows.filter((r) => r.notes > 0);
assert.deepEqual(
  rows.map((r) => r.id),
  ids,
);
assert.equal(new Set(ids).size, 20);
const probe = JSON.parse(readFileSync(file('probe60.json')));
assert.equal(new Set(probe).size, 60);
assert(ids.every((id) => probe.includes(id)));
const readers = new Map(),
  assessments = new Map();
function unique(map, entry) {
  if (map.has(entry.key)) assert.deepEqual(map.get(entry.key), entry);
  else map.set(entry.key, entry);
}
for (const r of rows) {
  assert.equal(new Set(r.sessions).size, r.targets + 2);
  assert.equal(r.sessions.length, r.targets + 2);
  assert.match(r.corpus, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(r.arms), arms);
  for (const [stage, n] of [
    ['raw', r.sessions.length],
    ['generated', r.notes],
  ]) {
    const s = r.build[stage];
    assert.equal(s.ready + s.failed + s.skipped, n);
    assert.equal(
      sum(s.errors, (e) => e.count),
      s.failed + s.skipped,
    );
  }
  const answers = new Map();
  for (const arm of arms) {
    const a = r.arms[arm];
    for (const [ranks, n] of [
      [a.ranks, a.count],
      [a.after, a.selected],
    ]) {
      assert.equal(ranks.length, r.targets);
      assert(ranks.every((k) => Number.isInteger(k) && k >= 0 && k <= n));
    }
    assert(a.count <= 5 && a.selected <= a.count);
    assert(a.after.every((rank, i) => !rank || a.ranks[i] > 0));
    assert(!a.assessment.fallback || a.assessment.called);
    for (const usage of [
      a.reader,
      a.assessment,
      r.judge,
      r.build.raw,
      r.build.generated,
      r.build.notes,
    ]) {
      assert(Number.isFinite(usage.ms) && usage.ms >= 0);
      if (usage.input === null) {
        assert(usage === a.assessment);
        continue;
      }
      assert(
        Number.isInteger(usage.input) &&
          Number.isInteger(usage.output) &&
          usage.input >= usage.cached &&
          usage.cached >= 0,
      );
    }
    assert.equal(typeof a.correct, 'boolean');
    if ('AB'.includes(arm)) assert.equal(a.graphCandidates, 0);
    if (answers.has(a.position)) assert.equal(answers.get(a.position), a.correct);
    answers.set(a.position, a.correct);
    unique(readers, { ...a.reader, position: a.position, correct: a.correct });
    unique(assessments, { ...a.assessment, reader: a.reader.key });
  }
  if (!r.notes) {
    assert.equal(r.arms.A.assessment.key, r.arms.B.assessment.key);
    assert.equal(r.arms.C.assessment.key, r.arms.E.assessment.key);
    assert.equal(r.arms.B.assessment.key, r.arms.D.assessment.key);
  }
}
const lines = [];
const line = (s) => lines.push(s);
function table(head, body) {
  line('| ' + head.join(' | ') + ' |');
  line('| ' + head.map(() => '---').join(' | ') + ' |');
  for (const values of body) line('| ' + values.join(' | ') + ' |');
  line('');
}
line('# Paired product measurements\n');
line(
  `Each arm uses all ${rows.length} questions, ${total((r) => r.sessions.length)} sessions, ${total((r) => r.messages)} messages and ${total((r) => r.chunks)} raw chunks. Generation produced ${total((r) => r.notes)} notes across ${hasNotes.length} questions. See [protocol and limits](README.md).\n`,
);
line('## Quality\n');
table(
  [
    'Arm',
    'All sources in top 5',
    'All sources injected',
    'Correct / 20',
    'Correct on ' + hasNotes.length + ' with notes',
    'Graph returned candidates',
    'Fallback',
  ],
  arms.map((a) => [
    a,
    count(a, before),
    count(a, after),
    count(a, (x) => x.correct),
    count(a, (x) => x.correct, hasNotes),
    count(a, (x) => x.graphCandidates > 0),
    count(a, (x) => x.assessment.fallback),
  ]),
);
line(
  'Changed inputs count distinct ordered recall payloads. Gains and losses list questions that changed answer correctness.\n',
);
table(
  [
    'Change',
    'Changed inputs',
    'Changed reader prompts',
    'Different fallback status',
    'Gains',
    'Losses',
    'Net',
  ],
  ['AB', 'AC', 'BD', 'BE', 'CE', 'DE', 'AE'].map(([a, b]) => {
    const matches = (fn) => rows.filter((r) => fn(r.arms[a], r.arms[b]));
    const gains = matches((x, y) => !x.correct && y.correct);
    const losses = matches((x, y) => x.correct && !y.correct);
    const names = (list) => list.map((r) => r.id).join(', ') || '–';
    return [
      a + ' → ' + b,
      matches((x, y) => x.assessment.key !== y.assessment.key).length,
      matches((x, y) => x.reader.key !== y.reader.key).length,
      matches((x, y) => x.assessment.fallback !== y.assessment.fallback).length,
      names(gains),
      names(losses),
      gains.length - losses.length,
    ];
  }),
);
line(
  'Pairs without fallback in either arm help separate the relevance decision from the local fallback. The subsets can differ between comparisons.\n',
);
table(
  ['Change', 'Pairs', 'Correct before', 'Correct after'],
  ['AB', 'AC', 'BD', 'BE', 'CE', 'DE', 'AE'].map(([a, b]) => {
    const clean = rows.filter((r) => ![a, b].some((arm) => r.arms[arm].assessment.fallback));
    return [
      a + ' → ' + b,
      clean.length,
      count(a, (x) => x.correct, clean),
      count(b, (x) => x.correct, clean),
    ];
  }),
);
line('## Construction across 20 stores\n');
line(
  `Raw indexing without graphs took ${(total((r) => r.build.baseMs) / 1000).toFixed(1)} s summed across stores, including startup and queue polling. The model times below sum observed calls and exclude local indexing. Cached tokens are included in input.\n`,
);
const cost = (items) =>
  ['calls', 'input', 'cached', 'output', 'ms'].map((k) => sum(items, (x) => x[k]));
const stages = { A: [], B: ['notes'], C: ['raw'], D: ['notes', 'generated'], E: ['notes', 'raw'] };
const buildCosts = (keys) => cost(rows.flatMap((r) => keys.map((k) => r.build[k])));
const header = ['Calls', 'Input', 'Cached', 'Output', 'Model ms'];
table(
  ['Arm', ...header],
  arms.map((a) => [a, ...buildCosts(stages[a])]),
);
table(
  ['Graph source', 'Stores with facts', 'Facts', 'Ready docs', 'Failed', 'Skipped', ...header],
  ['raw', 'generated'].map((k) => [
    k,
    total((r) => r.build[k].facts > 0),
    ...['facts', 'ready', 'failed', 'skipped'].map((f) => total((r) => r.build[k][f])),
    ...buildCosts([k]),
  ]),
);
for (const r of rows)
  for (const k of ['raw', 'generated'])
    for (const e of r.build[k].errors)
      line(`- ${r.id} · ${k} · ${e.reason} × ${e.count} documents`);
line('\n## Query costs\n');
line(
  'Medians are per query. Token totals cover only metered assessments in each arm. The combined median uses the sum of search and injection times per question.\n',
);
table(
  [
    'Arm',
    'Warm search ms',
    'Injection ms',
    'Combined ms',
    'Metered / called',
    'Input',
    'Cached',
    'Output',
  ],
  arms.map((a) => {
    const v = rows.map((r) => r.arms[a]);
    const measured = v.map((x) => x.assessment).filter((x) => x.input != null);
    return [
      a,
      med(v.map((x) => x.ms)),
      med(v.map((x) => x.assessment.ms)),
      med(v.map((x) => x.ms + x.assessment.ms)),
      measured.length + ' / ' + count(a, (x) => x.assessment.called),
      ...['input', 'cached', 'output'].map((k) => sum(measured, (x) => x[k])),
    ];
  }),
);
const calls = [...assessments.values()].filter((x) => x.called);
const measured = calls.filter((x) => x.input != null);
line(
  `Counting shared requests once, ${measured.length} of ${calls.length} assessment requests reported usage. Missing usage is unknown. The reader and grader are evaluation overhead.\n`,
);
table(
  ['Stage', ...header],
  [
    ['All builds', ...buildCosts(['notes', 'raw', 'generated'])],
    ['Metered assessments', ...cost(measured.map((x) => ({ ...x, calls: 1 })))],
    ['Reader', ...cost([...readers.values()])],
    ['Judge', ...cost(rows.map((r) => r.judge))],
  ],
);
line('## Per question\n');
line(
  'Cells show full coverage before injection, full coverage after injection and answer correctness, in that order. A 1 means success. A dagger (†) indicates fallback.\n',
);
table(
  ['Question', 'Type', 'Notes', 'Raw facts', 'Note facts', ...arms],
  rows.map((r) => [
    r.id,
    r.type,
    r.notes,
    r.build.raw.facts,
    r.build.generated.facts,
    ...Object.values(r.arms).map(
      (a) =>
        [before(a), after(a), a.correct].map(Number).join('') + (a.assessment.fallback ? '†' : ''),
    ),
  ]),
);
const report = lines.join('\n');
assert(!/NaN|undefined/.test(report));
if (process.argv.includes('--check'))
  assert.equal(
    readFileSync(file('RESULTS.md'), 'utf8').replace(/ +/g, ' ').replace(/-{3,}/g, '---'),
    report.replace(/ +/g, ' ').replace(/-{3,}/g, '---'),
  );
else writeFileSync(file('RESULTS.md'), report);
console.log('Verified', rows.length, 'paired questions');
