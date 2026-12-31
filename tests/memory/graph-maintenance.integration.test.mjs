import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemorySqlite } from '../support/memory-sqlite.mjs';
import {
  createGraphExtractor,
  createMemoryService,
  parseMemoryConfiguration,
} from '../../packages/memory/dist/index.js';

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

test('graph facts survive a failed refresh and are replaced only by a current successful claim', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-graph-refresh-'));
  const storage = await openMemorySqlite({ dataRoot: root });
  t.after(async () => {
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  const store = storage.memory;
  const old = 'fact-graph-lines-v3:filtered:embedding-a';
  const current = 'fact-graph-lines-v3:filtered:embedding-b';
  const filter = { includePreviousGraph: true };
  const candidates = () => store.graphCandidates(ctx.scope, current, filter, 10);
  const configure = (graph) => store.configureProfiles({ vector: null, graph });
  const doc = {
    memoryId: 'atlas',
    operationId: 'write',
    expectedRevision: null,
    requestHash: 'request',
    contentHash: 'content',
    document: { title: 'Atlas', content: quote, source: { kind: 'note', id: 'a' } },
    chunks: [
      {
        chunkId: 'c',
        content: quote,
        sourceSpan: { start: 0, end: quote.length },
        headingPath: [],
        searchText: quote,
      },
    ],
    keywordVersion: 'kw',
    vectorProfile: null,
    graphProfile: old,
    graphNotRequested: false,
  };
  await store.upsert(ctx, doc);
  const fact = {
    factId: 'first',
    chunkId: 'c',
    statement: quote,
    predicate: 'responsible_for',
    subject: { key: 'lin', name: 'Lin', type: 'ACTOR', subtype: 'person', identity: 'local' },
    value: 'Atlas',
    polarity: 'affirmed',
    status: 'current',
    causes: [],
    quotes: [{ start: 0, end: quote.length, text: quote }],
    vector: [1, 0],
  };
  await store.completeJob(await store.claimJob('graph', old), { graph: [fact] });
  await configure(null);
  await configure(old);
  assert.equal(await store.claimJob('graph', old), null);
  await configure(current);
  assert.equal((await candidates())[0]?.fact.factId, 'first');
  assert.equal((await candidates())[0].fact.vector, undefined);
  assert.deepEqual(await store.graphCandidates(ctx.scope, current, {}, 10), []);
  assert.deepEqual(await store.graphCandidates(ctx.scope, old, filter, 10), []);
  const obsolete = await store.claimJob('graph', current);
  await configure('other');
  assert.equal(await store.completeJob(obsolete, { graph: [] }), false);
  await configure(current);
  const job = await store.claimJob('graph', current);
  await store.failJob(job, 'graph_http_error');
  await configure('other');
  await configure(current);
  assert.equal(await store.claimJob('graph', current), null);
  assert.equal((await store.browseGraph(ctx.scope, current, filter, 'Lin', 10)).length, 1);
  assert.equal((await store.get(ctx.scope, 'atlas')).index.graph.state, 'failed');
  assert.equal(await store.retryFailedGraph(ctx.scope, current), 1);
  const retry = await store.claimJob('graph', current);
  assert.equal((await candidates()).length, 1);
  assert.equal(
    await store.completeJob(retry, { graph: [{ ...fact, factId: 'second', vector: [0, 1] }] }),
    true,
  );
  const hits = await candidates();
  assert.deepEqual(
    hits.map(({ fact }) => fact.factId),
    ['second'],
  );
  assert.deepEqual(hits[0].fact.vector, [0, 1]);
  const next = 'fact-graph-lines-v3:filtered:embedding-c';
  await configure(next);
  const previous = await store.graphCandidates(ctx.scope, next, filter, 10);
  assert.equal(previous[0].fact.factId, 'second');
  assert.equal(previous[0].fact.vector, undefined);
  await configure('fact-graph-lines-v3:unfiltered');
  assert.deepEqual(
    await store.graphCandidates(ctx.scope, 'fact-graph-lines-v3:unfiltered', filter, 10),
    [],
  );
  await configure(next);
  await store.upsert(ctx, {
    ...doc,
    operationId: 'edit',
    requestHash: 'edit',
    contentHash: 'changed',
    expectedRevision: 1,
    graphProfile: current,
  });
  assert.deepEqual(await candidates(), []);
});

test('upgrading a matching graph and switching generation models does not replay billed jobs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-graph-upgrade-'));
  const storage = await openMemorySqlite({ dataRoot: root });
  const config = parseMemoryConfiguration(
    { graph: { enabled: true, llm: { provider: 'model-settings' } } },
    root,
  );
  const original = createGraphExtractor({ ...config.graph.llm, model: 'first' });
  const changed = createGraphExtractor({ ...config.graph.llm, model: 'second' });
  let calls = 0;
  let service;
  t.after(async () => {
    await service?.close();
    await storage.close();
    await rm(root, { recursive: true, force: true });
  });
  const open = (graph) =>
    createMemoryService({
      storage: storage.memory,
      config,
      graph: {
        ...graph,
        extractBatch: undefined,
        async extract(job) {
          calls++;
          if (job.memoryId === 'failed' && calls === 2) throw new Error('model unavailable');
          return [
            {
              factId: job.memoryId,
              chunkId: job.chunks[0].chunkId,
              statement: quote,
              predicate: 'responsible_for',
              subject: {
                key: 'lin',
                name: 'Lin',
                type: 'ACTOR',
                subtype: 'person',
                identity: 'local',
              },
              value: 'Atlas',
              polarity: 'affirmed',
              status: 'current',
              causes: [],
              quotes: [{ start: 0, end: quote.length, text: quote }],
            },
          ];
        },
        async request() {
          return { decisions: [] };
        },
        async close() {
          await graph.close?.();
        },
      },
    });
  service = await open({ profile: original.legacyProfile });
  for (const id of ['ready', 'failed']) {
    await service.upsert(ctx, {
      memoryId: id,
      operationId: id,
      expectedRevision: null,
      title: id,
      content: quote,
      format: 'markdown',
      source: { kind: 'note', id },
    });
    await until(
      () => service.get(ctx, id),
      (m) => m?.index.graph.state === id,
    );
  }
  await storage.memory.recordMemoryLinks(ctx.scope, original.legacyProfile, {
    entities: [{ leftKey: 'a', rightKey: 'b', verdict: 'same' }],
    facts: [],
  });
  for (const extractor of [original, changed]) {
    await service.close();
    service = await open(extractor);
    const result = await service.recall(ctx, {
      query: 'Atlas',
      mode: 'graph',
      rerank: false,
    });
    assert.deepEqual(
      result.items.map((i) => i.memoryId),
      ['ready'],
    );
    assert.equal((await service.get(ctx, 'failed')).index.graph.state, 'failed');
    assert.equal(
      (await storage.memory.memoryLinks(ctx.scope, extractor.profile)).entities.length,
      1,
    );
    assert.equal(calls, 2);
  }
  assert.equal((await service.retryGraph(ctx)).queued, 1);
  await until(
    () => service.get(ctx, 'failed'),
    (m) => m?.index.graph.state === 'ready',
  );
  assert.equal(calls, 3);
});
