// Build a disposable index with no access to the private replay.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { originalDocument } from '../chat-documents.mjs';
const start = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'hh-frame-'));
const q = { before: '2030-01-02' };
const rows = [
  'before two',
  'elsewhere',
  'before one',
  'keyword',
  'after one',
  'after two',
  'future',
].map((text, i) => ({
  id: 'record-' + i,
  kind: 'event',
  conversation_id: i === 1 ? 'other' : 'thread',
  text,
  available_at: i === 6 ? q.before : '2030-01-01',
}));
rows[2].text = '🌏'.repeat(201) + ' before one';
const chunks = rows.map((r, id) => {
  const x = { id, source: r.id, time: r.available_at, role: r.kind, text: r.text, offset: 0 };
  return { ...x, content: originalDocument(x).content };
});
let frame;
try {
  process.chdir(dir);
  mkdirSync('local/abd', { recursive: true });
  writeFileSync('local/abd/material.json', JSON.stringify([rows, []]));
  writeFileSync('local/abd/chunks.json', JSON.stringify(chunks));
  ({ frame } = await import('./frame.mjs'));
} finally {
  process.chdir(start);
  rmSync(dir, { recursive: true, force: true });
}
const hit = (i) => ({ memoryId: 'raw-' + i });
test('previews and clicked documents have independent context windows', () => {
  const run = (a) => frame(q, a, { items: [hit(3)] }, 'keyword');
  const c = run('C'),
    n = run('N'),
    d = run('D');
  assert.deepEqual(c.output, d.output);
  assert.equal(c.output.items.length, 1);
  assert.deepEqual(
    n.spans.map((s) => s.rel),
    [0, -1, 1],
  );
  assert.equal(Array.from(n.output.items[1].content).length, 200);
  assert(n.output.items[1].content.endsWith('before one'));
  assert.equal(n.docs['raw-3'].content, chunks[3].content);
  assert.deepEqual(
    d.docs['raw-3'].extra.map((s) => s.rel),
    [-2, -1, 0, 1, 2],
  );
  assert(!d.docs['raw-3'].content.includes('elsewhere'));
});
test('same-thread windows exclude the cutoff and deduplicate shared messages', () => {
  const n = frame(q, 'N', { items: [hit(4), hit(5)] }, 'after');
  assert.deepEqual(
    n.spans.map((s) => s.source),
    ['record-4', 'record-5', 'record-3'],
  );
  const d = frame(q, 'D', { items: [hit(5)] }, 'after');
  assert(!d.docs['raw-5'].content.includes('future'));
  assert.throws(() => frame(q, 'C', { items: [hit(6)] }, 'future'));
});
