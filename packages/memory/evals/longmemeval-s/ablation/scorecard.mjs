import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { ids, read } from './common.mjs';

const file = (name) => new URL(name, import.meta.url);
const probe = read(file('probe60.json'));
const rows = readFileSync(file('scores.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((s) => JSON.parse(s));
const pilot = rows.filter((r) => ids.includes(r.id));
const extra = rows.filter((r) => !ids.includes(r.id));
const retrieval = 'ABCDE',
  arms = 'ZN' + retrieval;
assert.equal(rows.length, 60);
assert.equal(pilot.length, 20);
assert.deepEqual(
  rows.slice(0, 20).map((r) => r.id),
  ids,
);
assert.equal(new Set(probe).size, 60);
assert.deepEqual(rows.map((r) => r.id).sort(), probe.sort());
const judgments = new Map(),
  readers = new Map(),
  ranks = new Map();
function consistent(map, key, value) {
  if (map.has(key)) assert.deepEqual(map.get(key), value);
  map.set(key, value);
}
const digest = (s) => assert.match(s, /^[a-f0-9]{64}$/);
const abs = (r) => r.id.includes('_abs');
const factual = rows.filter((r) => !abs(r));
const multi = factual.filter((r) => r.type === 'multi-session');
const clean = factual.filter((r) => [...retrieval].every((a) => r.arms[a].votes.length === 3));
for (const r of rows) {
  digest(r.corpus);
  assert.equal(r.sessions.length, r.targets + 2);
  assert.equal(new Set(r.sessions).size, r.sessions.length);
  assert.deepEqual(Object.keys(r.arms).sort(), [...arms].sort());
  for (const a of arms) {
    const v = r.arms[a];
    for (const k of [v.answer, v.reader, v.judge]) digest(k);
    assert.match(v.votes, /^[YN]{3}([YN]{2})?$/);
    if (v.votes.length === 3) assert.equal(new Set(v.votes).size, 1);
    else if (new Set(v.votes.slice(0, 3)).size === 1)
      assert(r.id === '06f04340' && v.votes === 'NNNYY');
    consistent(judgments, r.id + v.answer, [v.judge, v.votes]);
    consistent(readers, r.id + (retrieval.includes(a) ? 'read' : 'control') + v.reader, v.answer);
    if (!retrieval.includes(a)) continue;
    digest(v.rankKey);
    consistent(ranks, r.id + v.rankKey, [v.after, v.selected, v.assessment, v.reader]);
    assert(v.count <= 5 && v.selected <= v.count && v.crossSession <= v.twoHop);
    for (const [xs, n] of [
      [v.ranks, v.count],
      [v.after, v.selected],
    ]) {
      assert.equal(xs.length, r.targets);
      assert(xs.every((x) => Number.isInteger(x) && x >= 0 && x <= n));
    }
    assert(v.assessment.input > 0 && v.assessment.ms > 0 && v.ms >= 0);
    if ('AB'.includes(a)) assert.equal(v.graphCandidates + v.twoHop, 0);
  }
}
const sum = (xs, f) => xs.reduce((n, r) => n + Number(f(r)), 0);
const score = (r, a) =>
  Number(sum([...r.arms[a].votes], (x) => x === 'Y') > r.arms[a].votes.length / 2);
const count = (xs, a) => sum(xs, (r) => score(r, a));
const lines = [];
const line = (s) => lines.push(s);
function table(headers, data) {
  line('| ' + headers.join(' | ') + ' |');
  line('| ' + headers.map(() => '---').join(' | ') + ' |');
  for (const values of data) line('| ' + values.join(' | ') + ' |');
  line('');
}
line('# LongMemEval-S paired probe with completed Luna assessments\n');
line(
  'See [method and reproduction](README.md) and [per-question measurements](scores.jsonl). Each score is a count of correct answers. The pilot and extension are disjoint. Answerable questions exclude the official abstention cases.\n',
);
const labels = [
  'Z Empty evidence',
  'N No history',
  'A Raw',
  'B Raw + notes',
  'C Raw + raw graph',
  'D B + note graph',
  'E B + raw graph',
];
const groups = [
  pilot,
  extra,
  rows,
  extra.filter((r) => !abs(r)),
  factual,
  rows.filter(abs),
  multi,
  clean,
];
table(
  [
    'Arm',
    ...[
      'Pilot',
      'New',
      'Total',
      'New answerable',
      'Answerable',
      'Abstention',
      'Answerable multi-session',
      'Sensitivity',
    ].map((s, i) => s + ' / ' + groups[i].length),
  ],
  [...arms].map((a, i) => [labels[i], ...groups.map((g) => count(g, a))]),
);
line(
  'Sensitivity excludes answerable questions with extra votes in any retrieval arm. Across ' +
    judgments.size +
    ' distinct question-answer pairs, ' +
    sum([...judgments.values()], (v) => v[1].length === 5) +
    ' had five votes. The others had three. Repeated votes measure consistency. They cannot rule out shared grading errors.\n',
);
line('## Answerable questions by category\n');
table(
  ['Category', 'Questions', ...arms],
  [...new Set(factual.map((r) => r.type))].sort().map((kind) => {
    const subset = factual.filter((r) => r.type === kind);
    return [kind, subset.length, ...[...arms].map((a) => count(subset, a))];
  }),
);
line('## Paired changes\n');
const diff = (xs, a, b) => xs.filter((r) => score(r, b) > score(r, a)).map((r) => r.id);
const pair = (xs, a, b) => diff(xs, a, b).length + ' / ' + diff(xs, b, a).length;
table(
  [
    'Change',
    'New wins / losses',
    'All wins / losses',
    'Answerable wins / losses',
    'Candidate inputs changed',
    'Reader inputs changed',
    'Gained IDs',
    'Lost IDs',
  ],
  ['ZA', 'AB', 'AC', 'BD', 'BE', 'CE', 'AE'].map(([a, b]) => [
    a + ' to ' + b,
    pair(extra, a, b),
    pair(rows, a, b),
    pair(factual, a, b),
    a === 'Z' ? 'N/A' : sum(rows, (r) => r.arms[a].rankKey !== r.arms[b].rankKey),
    sum(rows, (r) => r.arms[a].reader !== r.arms[b].reader),
    a === 'Z' ? 'See scores.jsonl' : diff(rows, a, b).join(', ') || 'None',
    diff(rows, b, a).join(', ') || 'None',
  ]),
);
line('## Where evidence survived\n');
line(
  'Counts below exclude abstention cases. Coverage requires every labeled session at least once. Two-hop groups are counted before assessment. Multiple groups can share facts. Only groups spanning distinct source conversations count as cross-session.\n',
);
const full = (r, a, k) => r.arms[a][k].every(Boolean);
table(
  [
    'Arm',
    'Top five / ' + factual.length,
    'Injected / ' + factual.length,
    'Multi-session top five / ' + multi.length,
    'Multi-session injected / ' + multi.length,
    'Multi-session correct with all sources',
    'Multi-session questions with cross-session groups',
    'Two-hop groups',
    'Cross-session groups',
    'Questions with cross-session groups',
  ],
  [...retrieval].map((a) => [
    a,
    sum(factual, (r) => full(r, a, 'ranks')),
    sum(factual, (r) => full(r, a, 'after')),
    sum(multi, (r) => full(r, a, 'ranks')),
    sum(multi, (r) => full(r, a, 'after')),
    sum(multi, (r) => full(r, a, 'after') && score(r, a)),
    sum(multi, (r) => r.arms[a].crossSession > 0),
    sum(factual, (r) => r.arms[a].twoHop),
    sum(factual, (r) => r.arms[a].crossSession),
    sum(factual, (r) => r.arms[a].crossSession > 0),
  ]),
);
line('## Construction and recall cost\n');
line(
  'Across ' +
    sum(rows, (r) => r.sessions.length) +
    ' session instances and ' +
    sum(rows, (r) => r.messages) +
    ' messages, the stores contained ' +
    sum(rows, (r) => r.chunks) +
    ' raw chunks and ' +
    sum(rows, (r) => r.notes) +
    ' notes. ' +
    sum(rows, (r) => !r.notes) +
    ' questions produced no notes. There were ' +
    ranks.size +
    ' distinct assessments.\n',
);
line(
  'Construction totals cover all 60 private corpora. Each component is counted once. Times sum model calls and exclude local indexing. Inputs include cached tokens. A has no model construction cost. B adds notes, C adds raw graph, D adds notes and note graph, E adds notes and raw graph.\n',
);
table(
  ['Component', 'Calls', 'Input', 'Cached', 'Output', 'Call seconds', 'Facts', 'Failed jobs'],
  ['notes', 'raw', 'generated'].map((k, i) => [
    ['Notes', 'Raw graph', 'Note graph'][i],
    ...['calls', 'input', 'cached', 'output'].map((f) => sum(rows, (r) => r.build[k][f])),
    Math.round(sum(rows, (r) => r.build[k].ms) / 1000),
    ...['facts', 'failed'].map((f) => (i ? sum(rows, (r) => r.build[k][f]) : 'N/A')),
  ]),
);
line(
  'Local recall uses the median of three warm searches per question. Assessment cost is attributed to each standalone arm even when an identical payload was shared. Latencies are nearest-rank percentiles under variable machine load. Reader and grading calls are excluded.\n',
);
function pct(xs, p) {
  return xs.sort((x, y) => x - y)[Math.ceil(p * xs.length) - 1];
}
table(
  [
    'Arm',
    'Recall p50 ms',
    'Recall p95 ms',
    'Assessment p50 ms',
    'Assessment p95 ms',
    'Mean input',
    'Mean cached',
    'Mean output',
  ],
  [...retrieval].map((a) => [
    a,
    ...[0.5, 0.95].map((p) =>
      pct(
        rows.map((r) => r.arms[a].ms),
        p,
      ),
    ),
    ...[0.5, 0.95].map((p) =>
      pct(
        rows.map((r) => r.arms[a].assessment.ms),
        p,
      ),
    ),
    ...['input', 'cached', 'output'].map((f) =>
      Math.round(sum(rows, (r) => r.arms[a].assessment[f]) / rows.length),
    ),
  ]),
);
const report = lines.join('\n');
function normalize(text) {
  return text.replace(/ +/g, ' ').replace(/-{3,}/g, '---');
}
if (process.argv.includes('--check'))
  assert.equal(normalize(readFileSync(file('PROBE.md'), 'utf8')), normalize(report));
else writeFileSync(file('PROBE.md'), report);
