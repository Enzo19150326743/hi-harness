import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemorySqlite } from '../support/memory-sqlite.mjs';
import { createMemoryService, parseMemoryConfiguration } from '../../packages/memory/dist/index.js';

const ctx = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'g' },
  principalId: 'a',
  requestId: 'r',
  traceId: 'r',
};
const quote = 'Lin owns Atlas';

async function until(read, done) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const value = await read();
    if (done(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('condition not reached');
}

test('new facts start one background graph maintenance per Agent a day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T08:00:00Z') });
  const root = await mkdtemp(join(tmpdir(), 'hh-graph-maintenance-'));
  const storage = await openMemorySqlite({ dataRoot: root });
  const reviews = [];
  let admissions = 0;
  const store = await createMemoryService({
    storage: storage.memory,
    config: parseMemoryConfiguration({ graph: { llm: { provider: 'model-settings' } } }, root),
    canStartBackground: async () => {
      admissions += 1;
      return true;
    },
    graph: {
      profile: 'fixture-graph',
      async extract(job) {
        const chunk = job.chunks[0];
        const start = chunk.sourceSpan.start + chunk.content.indexOf(quote);
        // Each memory names the project with its own local entity, so two memories form a pair.
        return [
          {
            factId: 'f-' + job.memoryId,
            chunkId: chunk.chunkId,
            statement: 'Lin is responsible for Atlas.',
            predicate: 'responsible_for',
            subject: {
              key: 'person:lin',
              name: 'Lin',
              type: 'ACTOR',
              subtype: 'person',
              identity: 'local',
            },
            object: {
              key: 'project:atlas-' + job.memoryId,
              name: 'Atlas',
              type: 'CONCEPT',
              subtype: 'project',
              identity: 'local',
            },
            polarity: 'affirmed',
            status: 'current',
            causes: [],
            quotes: [{ start, end: start + quote.length, text: quote }],
          },
        ];
      },
      async request(_context, prompt) {
        reviews.push(prompt);
        return { decisions: prompt.includes('"p1"') ? [{ id: 'p1', verdict: 'same' }] : [] };
      },
      async close() {},
    },
  });
  t.after(async () => {
    await store.close();
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  async function remember(memoryId) {
    await store.upsert(ctx, {
      memoryId,
      operationId: memoryId,
      expectedRevision: null,
      title: memoryId,
      content: `Rollout note: ${quote} and reports every Friday.`,
      format: 'markdown',
      source: { kind: 'note', id: memoryId },
    });
    await until(
      () => store.get(ctx, memoryId),
      (memory) => memory?.index.graph.state === 'ready',
    );
  }
  const settled = (startedAfter) =>
    until(
      () => store.maintenance(ctx),
      (status) =>
        status.startedAt > startedAfter &&
        (status.state === 'succeeded' || status.state === 'failed'),
    );

  await remember('m1');
  const first = await settled('');
  assert.equal(first.trigger, 'automatic');
  assert.equal(first.state, 'succeeded');
  assert.equal(first.summary.entityCandidates, 0, 'one memory has no pair to review yet');
  assert.ok(admissions > 0, 'automatic maintenance passes the background admission check');

  // Within the day, more facts wait instead of starting another run.
  t.mock.timers.setTime(Date.parse('2026-12-09T20:00:00Z'));
  await remember('m2');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await store.maintenance(ctx)).startedAt, first.startedAt);
  assert.equal(reviews.length, 0);

  // A day later, the next stored facts review the pair the earlier memory left behind.
  t.mock.timers.setTime(Date.parse('2026-12-10T09:00:00Z'));
  await remember('m3');
  const next = await settled(first.startedAt);
  assert.equal(next.trigger, 'automatic');
  assert.equal(next.state, 'succeeded', JSON.stringify(next));
  assert.ok(next.summary.entitiesMerged >= 1, JSON.stringify(next.summary));
  assert.match(reviews[0], /Atlas/);

  // A manual request still runs and reports its own trigger.
  const manual = await store.maintain(ctx);
  assert.equal(manual.trigger, 'manual');
});
