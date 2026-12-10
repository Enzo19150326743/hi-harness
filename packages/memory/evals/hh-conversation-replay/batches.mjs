import assert from 'node:assert/strict';
import { rows, qs, read, hash } from './common.mjs';

export function batches() {
  const { source, decisions } = read('local/decisions.json');
  const events = rows.filter((r) => r.kind === 'event');
  assert.equal(source, hash(events));
  assert.equal(Object.keys(decisions).length, events.length);
  assert(events.every((r) => ['record', 'trash'].includes(decisions[r.id])));
  const selected = rows.filter((r) => r.kind === 'message' || decisions[r.id] === 'record');
  const result = [];
  // A question observes the available tail. Never schedule a batch across a cutoff.
  let cursor = 0;
  for (const q of qs) {
    const pending = new Map(),
      groups = [];
    while (cursor < selected.length && selected[cursor].available_at < q.before) {
      const r = selected[cursor++];
      const id = r.kind === 'event' ? 'events' : r.conversation_id;
      let g = pending.get(id);
      const turn = r.kind === 'event' || r.role === 'user';
      if (g && ((turn && g.turns === 20) || g.chars + r.text.length > 65000)) {
        groups.push(g.rows);
        g = null;
      }
      g ??= { rows: [], turns: 0, chars: 0 };
      g.rows.push(r);
      g.chars += r.text.length;
      if (turn) g.turns++;
      pending.set(id, g);
    }
    groups.push(...Array.from(pending.values(), (g) => g.rows));
    groups.sort(
      (a, b) =>
        a.at(-1).available_at.localeCompare(b.at(-1).available_at) ||
        a.at(-1).id.localeCompare(b.at(-1).id),
    );
    result.push({ q, groups });
  }
  assert.deepEqual(
    result.flatMap((x) => x.groups.flat().map((r) => r.id)).sort(),
    selected.map((r) => r.id).sort(),
  );
  return result;
}
