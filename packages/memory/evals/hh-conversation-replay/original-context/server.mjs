import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { runtimeMemoryConfiguration } from '../../../../../apps/runtime-service/dist/launch/memory-configuration.js';
import { createEmbeddingProvider, parseMemoryConfiguration } from '../../../dist/index.js';
import { recallMemory } from '../../../dist/retrieval.js';

import { tokenizeMemoryText } from '../../../dist/chunking.js';
const base = 'local/abd/';

process.umask(0o077);
if (!process.env.ABD_HH_HOME) throw Error('Specify ABD_HH_HOME with the local GTE model');
const dir = resolve(process.env.ABD_HH_HOME);
const emb = await runtimeMemoryConfiguration({ enabled: true }, dir);
const config = parseMemoryConfiguration(emb.memory, dir);
assert.equal(config.embedding.provider, 'local-onnx');
assert.equal(config.embedding.model, 'towing/gte-small-zh');
const model = await createEmbeddingProvider(config.embedding, undefined, emb.transport);
const qs = JSON.parse(readFileSync(base + 'material.json'))[1];
const chunks = JSON.parse(readFileSync(base + 'chunks.json'));
const vectors = chunks.map(() => []);
for (const f of readdirSync(base).filter((f) => /^vec\d+\.bin$/.test(f))) {
  const buf = readFileSync(base + f);
  assert.equal(buf.length % 2052, 0);
  for (let i = 0; i < buf.length; i += 2052)
    vectors[buf.readUInt32LE(i)].push(new Float32Array(buf.buffer, buf.byteOffset + i + 4, 512));
}
console.log('missing', vectors.filter((x) => !x.length).length);
assert(vectors.every((x) => x.length));
const db = new DatabaseSync(':memory:');
db.exec('CREATE VIRTUAL TABLE ft USING fts5(title,body); BEGIN');
const insert = db.prepare("insert into ft(rowid,title,body) values(?,'',?)");
const ft = db.prepare(
  'select rowid from ft where ft match ? order by bm25(ft,5.0,1.0),cast(rowid as text) limit ?',
);
// One serialized reader moves the FTS corpus to each question's exclusive cutoff.
const hits = [];

const compare = (a, b) => (a.memoryId < b.memoryId ? -1 : a.memoryId > b.memoryId ? 1 : 0);
async function rank(q, input) {
  if (hits.length && hits.at(-1).document.source.occurredAt >= q.before) {
    const stop = hits.findIndex((h) => h.document.source.occurredAt >= q.before);
    db.prepare('DELETE FROM ft WHERE rowid>=?').run(stop);
    hits.length = stop;
  }
  while (hits.length < chunks.length && chunks[hits.length].time < q.before) {
    const x = chunks[hits.length],
      content = x.content,
      searchText = tokenizeMemoryText(content).join(' ');
    assert(!x.id || chunks[x.id - 1].time <= x.time);
    const document = {
      content,
      format: 'text',
      source: {
        kind: 'original',
        id: (x.role === 'event' ? 'event:' : '') + x.source,
        occurredAt: x.time,
      },
      tags: [],
      chunking: { strategy: 'auto', maxChars: 1200, overlapChars: 120 },
    };
    const hit = {
      memoryId: 'raw-' + x.id,
      revision: 1,
      document,
      chunk: {
        chunkId: 'c' + x.id,
        content,
        headingPath: [],
        sourceSpan: { start: 0, end: content.length },
        searchText,
        searchTitle: '',
      },
    };
    hits.push(hit);
    insert.run(x.id, searchText);
  }

  // Original-only fixture. The seven-day horizon applies only to event vectors.
  const storage = {
    keywordSearch: async (_, terms, filter, limit) =>
      terms.length
        ? ft.all(terms.map((x) => '"' + x + '"').join(' OR '), limit).map((x) => hits[x.rowid])
        : [],
    vectorCandidates: async (_, profile, filter, limit, visit) => {
      let scanned = 0;
      const out = [];
      const cutoff = Date.parse(q.before) - 7 * 86400000;
      for (const h of hits) {
        const x = chunks[+h.memoryId.slice(4)];
        if (x.role === 'event' && Date.parse(x.time) <= cutoff) continue;
        for (const vector of vectors[x.id]) {
          if (++scanned > limit) throw Error('vector_capacity_exceeded');
          if (visit) visit({ ...h, vector });
          else out.push({ ...h, vector });
        }
      }
      return out;
    },
    get: async (_, id) => ({ status: 'active', revision: 1, createdAt: chunks[+id.slice(4)].time }),
    timeCandidates: async (_, w, filter, limit) =>
      hits
        .filter(
          (h) => h.document.source.occurredAt >= w.from && h.document.source.occurredAt < w.to,
        )
        .sort(
          (a, b) =>
            b.document.source.occurredAt.localeCompare(a.document.source.occurredAt) ||
            compare(a, b),
        )
        .slice(0, limit),
  };
  assert.equal(input.topK, 5);
  assert.equal(input.filter.sourceKinds[0], 'original');
  const r = await recallMemory(
    { config, embedding: model, storage },
    {
      scope: { tenantId: 'local', accountId: 'local-developer', agentId: 'default' },
      requestId: q.id,
    },
    { ...input, now: q.before },
  );
  assert(!r.partial);
  return r;
}
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { frame } from './frame.mjs';
process.umask(0o077);
const key = randomUUID();
let serial = Promise.resolve();
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== key) {
    res.writeHead(401).end();
    return;
  }
  let raw = '';
  for await (const b of req) raw += b;
  const work = async () => {
    const { id, arm, input } = JSON.parse(raw),
      q = qs.find((x) => x.id === id);
    assert(q && ['A', 'C', 'N', 'D'].includes(arm));
    const r = await rank(q, input);
    const out = { ...frame(q, arm, r, input.query), hits: r.items };
    console.log(new Date().toISOString(), id, arm, r.items.length, out.chars, out.tokens);
    res.end(JSON.stringify(out));
  };
  serial = serial.then(work).catch((e) => {
    console.error(e.stack.slice(0, 420));
    res.writeHead(500).end();
  });
});
server.listen(0, '127.0.0.1', () =>
  writeFileSync(
    base + 'live/connection.json',
    JSON.stringify({ url: 'http://127.0.0.1:' + server.address().port, key, pid: process.pid }),
    { mode: 0o600 },
  ),
);
process.on('SIGTERM', async () => {
  server.close();
  await model.close();
  db.close();
  process.exit();
});
