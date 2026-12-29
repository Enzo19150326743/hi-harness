import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, globSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { hash, read } from './common.mjs';
import { select, pathFor } from './fixture.mjs';

const digest = (rows) => hash(JSON.stringify(rows));
function inspect(q, source) {
  const files = globSync(join(pathFor(q, source), '**/pa-memory.sqlite'));
  assert.equal(files.length, 1);
  const db = new DatabaseSync(files[0], { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT memory_id,value,segment_id,vector,profile FROM memory_chunks
 LEFT JOIN memory_vectors USING(memory_id,chunk_id,revision)`,
      )
      .all();
    const facts = db.prepare('SELECT * FROM memory_graph ORDER BY memory_id,fact_id').all();
    const docs = db
      .prepare("SELECT id,graph_state FROM memory_documents WHERE status='active'")
      .all();
    for (const doc of docs) {
      const expected = ['paired', 'generated'].includes(source)
        ? doc.id.startsWith('generated:')
        : source !== 'base' && doc.id.startsWith('s');
      assert.equal(doc.graph_state !== 'disabled', expected);
    }
    assert(
      facts.every((row) =>
        row.memory_id.startsWith(['paired', 'generated'].includes(source) ? 'generated:' : 's'),
      ),
    );
    // Ignore only per-write UUIDs. Compare chunk text, offsets, segment index, profile and vector bytes.
    function content(prefix) {
      const values = rows
        .filter((r) => r.memory_id.startsWith(prefix))
        .map((r) => {
          assert(r.vector);
          const { chunkId, ...chunk } = JSON.parse(r.value);
          assert(r.segment_id.startsWith(chunkId + ':'));
          return digest([
            r.memory_id,
            chunk,
            r.segment_id.slice(chunkId.length),
            r.profile,
            r.vector,
          ]);
        });
      return digest(values.sort());
    }
    return {
      raw: content('s'),
      notes: content('generated:'),
      chunks: db.prepare('SELECT count(*) n FROM memory_chunks').get().n,
      facts: facts.length,
      graph: digest([
        facts,
        db.prepare('SELECT * FROM memory_entity_links ORDER BY profile,left_key,right_key').all(),
        db.prepare('SELECT * FROM memory_fact_links ORDER BY profile,effect_fact,cause_fact').all(),
      ]),
    };
  } finally {
    db.close();
  }
}

function usage(dir) {
  const total = { calls: 0, input: 0, cached: 0, output: 0, ms: 0 };
  if (existsSync(dir))
    for (const name of readdirSync(dir).filter((s) => s.endsWith('.json'))) {
      const { usage, ms } = read(join(dir, name));
      total.calls++;
      total.input += usage.inputTokens;
      total.cached += usage.cachedInputTokens ?? 0;
      total.output += usage.outputTokens;
      total.ms += ms;
    }
  return total;
}
export function snapshot(q, paired = false) {
  const get = (s) => read(pathFor(q, s + '.json'));
  const sessions = select(q);
  const notes = get('notes');
  const raw = inspect(q, 'raw'),
    generated = inspect(q, paired ? 'paired' : 'generated'),
    combined = inspect(q, 'combined'),
    base = inspect(q, 'base');
  for (const snapshot of [generated, combined, base]) assert.equal(snapshot.raw, raw.raw);
  assert.equal(generated.notes, combined.notes);
  if (paired) assert.deepEqual(generated, inspect(q, 'generated'));
  assert.equal(raw.graph, combined.graph);
  assert.equal(notes.created, notes.docs.length);
  const build = { baseMs: get('base-done').ms, notes: usage(pathFor(q, 'notes-cache')) };
  for (const [name, snapshot] of Object.entries({ raw, generated })) {
    const {
      state: { graph },
    } = get(name + '-done');
    build[name] = {
      ...usage(pathFor(q, name + '-cache')),
      facts: snapshot.facts,
      ready: graph.readyDocuments,
      failed: graph.failedJobs,
      skipped: graph.skippedJobs,
      errors: graph.failures?.map(({ reason, count }) => ({ reason, count })) ?? [],
    };
  }
  return {
    id: q.question_id,
    type: q.question_type,
    corpus: digest(sessions.map((s) => [s.id, s.time, s.text])),
    sessions: sessions.map((s) => s.i),
    targets: sessions.filter((s) => s.isTarget).length,
    messages: sessions.reduce((n, s) => n + s.turns.length, 0),
    chunks: raw.chunks,
    notes: notes.docs.length,
    build,
  };
}
