// Only operate on private evaluation copies. Reuse the UUID from the graph-bearing
// replica on the replica where the same document has graph indexing disabled.
import { DatabaseSync } from 'node:sqlite';
import { globSync, cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { pathFor } from './fixture.mjs';
function database(q, source, readOnly) {
  const files = globSync(join(pathFor(q, source), '**/pa-memory.sqlite'));
  assert.equal(files.length, 1);
  return new DatabaseSync(files[0], { readOnly });
}
function chunks(db, prefix) {
  return db
    .prepare(
      'SELECT memory_id,chunk_id,value FROM memory_chunks WHERE memory_id LIKE ? ORDER BY memory_id,rowid',
    )
    .all(prefix + '%');
}
export function pairChunks(q, source, target, prefix) {
  const from = database(q, source, true);
  const to = database(q, target, false);
  try {
    to.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON');
    const expected = chunks(from, prefix);
    const actual = chunks(to, prefix);
    assert.equal(actual.length, expected.length);
    assert.equal(
      to
        .prepare(
          "SELECT count(*) n FROM memory_documents WHERE id LIKE ? AND graph_state != 'disabled'",
        )
        .get(prefix + '%').n,
      0,
    );
    assert.equal(
      to.prepare('SELECT count(*) n FROM memory_graph WHERE memory_id LIKE ?').get(prefix + '%').n,
      0,
    );
    const change = to.prepare(
      'UPDATE memory_chunks SET chunk_id=?,value=? WHERE memory_id=? AND chunk_id=?',
    );
    const vectors = to.prepare(
      'UPDATE memory_vectors SET chunk_id=?,segment_id=? || substr(segment_id,length(chunk_id)+1) WHERE memory_id=? AND chunk_id=?',
    );
    for (const [i, row] of actual.entries()) {
      const ref = expected[i];
      assert.equal(row.memory_id, ref.memory_id);
      const value = JSON.parse(row.value);
      assert.equal(value.chunkId, row.chunk_id);
      value.chunkId = ref.chunk_id;
      assert.deepEqual(value, JSON.parse(ref.value));
      if (row.chunk_id === ref.chunk_id) continue;
      assert.equal(
        change.run(ref.chunk_id, JSON.stringify(value), row.memory_id, row.chunk_id).changes,
        1,
      );
      assert(vectors.run(ref.chunk_id, ref.chunk_id, row.memory_id, row.chunk_id).changes > 0);
    }
    assert.deepEqual(chunks(to, prefix), expected);
    assert.deepEqual(to.prepare('PRAGMA foreign_key_check').all(), []);
    to.exec('COMMIT');
  } finally {
    to.close();
    from.close();
  }
}
export function pairedStore(q) {
  const copy = pathFor(q, 'paired');
  if (!existsSync(copy)) cpSync(pathFor(q, 'generated'), copy, { recursive: true });
  pairChunks(q, 'raw', 'paired', 's');
}
