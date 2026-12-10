import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { api, rows, qs, read, save, hash, pool } from './common.mjs';

const packages = resolve(process.env.HH_PACKAGES ?? '../../..');
const { compileMemoryDecisionContext } = await import(
  pathToFileURL(resolve(packages, 'context/dist/index.js'))
);
const plan = process.argv.includes('--plan');
const { createOpenAiChoiceProvider } = await import(
  pathToFileURL(resolve(packages, 'openai-decisions-client/dist/index.js'))
);
const model = 'gpt-6-luna';
const provider = createOpenAiChoiceProvider(model, (body) => api('decisions', body));
const batches = [];
let start = 0;
for (const q of qs) {
  let group = [],
    size = 0;
  while (start < rows.length && rows[start].available_at < q.before) {
    const r = rows[start++];
    if (r.kind !== 'event') continue;
    const n = JSON.stringify(r).length;
    if (group.length && (group.length >= 12 || size + n > 18500)) {
      batches.push(group);
      group = [];
      size = 0;
    }
    group.push(r);
    size += n;
  }
  if (group.length) batches.push(group);
}
const events = rows.filter((r) => r.kind === 'event');
assert.deepEqual(
  batches.flat().map((x) => x.id),
  events.map((x) => x.id),
);
console.log('Decisions plan', events.length, 'events', batches.length, 'requests');
let done = 0;
const decisions = {};
async function run(group) {
  const ctx = await compileMemoryDecisionContext({
    memory_profile: '',
    events: group.map((r) => ({
      event: {
        request_id: r.id,
        body: r.text,
        conversation_id: r.conversation_id,
        available_at: r.available_at,
      },
    })),
  });
  assert.equal(ctx.memoryQuestions.length, group.length);
  if (plan) return;
  const f = 'local/decision-' + hash([ctx, model]) + '.json';
  const tags = fs.existsSync(f) ? read(f) : await provider.evaluate(ctx);
  assert.equal(Object.keys(tags).length, group.length);
  for (const { id, request_id } of ctx.memoryQuestions) {
    assert(['record', 'trash'].includes(tags[id]), 'invalid Decisions response');
    decisions[request_id] = tags[id];
  }
  if (!fs.existsSync(f)) save(f, tags);
  if (process.argv.includes('--probe')) console.log(tags);
  if (++done % 50 === 0) console.log('Decisions', done, batches.length);
}
await run(batches[0]);
if (!process.argv.includes('--probe')) {
  await pool(batches.slice(1), 8, run);
  if (!plan) {
    assert.equal(Object.keys(decisions).length, events.length);
    save('local/decisions.json', { source: hash(events), decisions });
    console.log('record', Object.values(decisions).filter((t) => t === 'record').length);
  }
}
