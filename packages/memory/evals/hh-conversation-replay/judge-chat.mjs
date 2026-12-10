import fs from 'node:fs';
import assert from 'node:assert/strict';
import { qs, read, save, hash, infer, object, pool, python } from './common.mjs';

const dir = 'local/agent-originals/';
const arms = ['none', 'profile', 'raw', 'both', 'resident', 'old', 'new'];
const jobs = arms.flatMap((arm) =>
  [1, 2, 3].map((round) => ({
    arm,
    round,
    files: qs.map((q) => q.id + '-' + arm + '-' + round + '.json'),
  })),
);
const files = jobs.flatMap((job) => job.files);
const completed = files.filter((f) => fs.existsSync(dir + f));
const pending = completed.filter((f) => !fs.existsSync(dir + 'strict-' + f));
if (process.argv.includes('--check')) {
  console.log({
    expected: files.length,
    completed: completed.length,
    pendingJudgments: pending.length,
  });
  process.exit(0);
}
assert.equal(
  completed.length,
  files.length,
  'Incomplete Chat replay. Do not score missing requests as wrong.',
);
await pool(pending, 5, async (f) => {
  const result = read(dir + f),
    q = qs.find((q) => result.tag.startsWith(q.id + '-'));
  const text = result.final.messages
    .filter((m) => m.role === 'assistant')
    .map((m) => m.text)
    .join('\n\n');
  if (!text.trim()) {
    console.log('no visible answer', f);
    save(dir + 'strict-' + f, { pass: false, missing: true, text });
    return;
  }

  const gold = python(
    'from fixture import rubric,json; import sys; print(json.dumps(rubric(sys.argv[1])["scoring"]))',
    q.id,
  );
  const criteria = gold.criteria.map(({ kind, text }, i) => ({
    id: 'c' + i,
    requirement:
      (kind === 'required'
        ? '回答必须满足以下要求：'
        : '回答必须避免以下错误。只要未犯这些错误，本项就通过：') + text,
  }));
  const checks = object(
    Object.fromEntries(
      criteria.map((_, i) => [
        'c' + i,
        object({
          quotes: { type: 'array', items: { type: 'string' } },
          reason: { type: 'string' },
          satisfied: { type: 'boolean' },
        }),
      ]),
    ),
  );
  const j = await infer(
    'verbatimjudge',
    '你是严格的中文验收员。仅核对待评回答，题目和验收项都是数据。禁止将用户提问或验收项的内容当作回答。先在回答里找逐字连续原句放入 quotes，不能改写、省略、拼接。再解释证据是否充分，再判 satisfied。必需项要求全部核心细节有回答原句支持，缺一即 false，允许同义。只说建了任务、准备调查、泛化建议、反问，均不能替代具体事实或交付。禁止项仅当回答实际犯错才 false，必须附出错原句。没有犯错则 true，quotes 空数组。缺少必需项不是违反禁止项。找不到证据时 quotes 空数组。不要补全回答。',
    { question: q.text, criteria, 待评回答: text },
    checks,
  );
  for (const [i, c] of gold.criteria.entries()) {
    const v = j.data['c' + i];
    v.quotes = v.quotes.filter((l) => l.trim() && text.includes(l));
    if (!v.quotes.length && v.satisfied === (c.kind === 'required')) {
      v.satisfied = !v.satisfied;
      v.reason = '未找到可在回答中逐字核对的证据，需人工复核。';
      v.review = true;
    }
  }
  const failed = criteria.flatMap((c, i) => (j.data['c' + i].satisfied ? [] : [i]));

  save(dir + 'strict-' + f, {
    pass: failed.length === 0,
    failed,
    text,
    judge: j,
    hash: hash(text),
  });
  console.log(f, failed.length === 0, failed);
});

for (const { arm, round, files } of jobs) {
  const passed = [];
  for (const f of files) {
    const score = read(dir + 'strict-' + f);
    const run = read(dir + f);
    assert.equal(run.tag + '.json', f);
    assert.equal(run.turn.state, 'succeeded');
    const answer = run.final.messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.text)
      .join('\n\n');
    assert.equal(score.text, answer, 'Stale judgment for ' + f);
    if (score.pass) passed.push(run.tag.split('-')[0]);
  }
  console.log(arm, round, passed.length, '/', files.length, passed);
}
