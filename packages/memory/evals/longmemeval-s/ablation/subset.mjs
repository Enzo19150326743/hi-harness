import assert from 'node:assert/strict';
import { join } from 'node:path';
import { read, save, DATA, OUT } from './common.mjs';
const full = read(DATA);
const byId = new Map(full.map((q) => [q.question_id, q]));
const ids = read(new URL('probe60.json', import.meta.url));
assert.equal(new Set(ids).size, 60);
assert(
  ids.every((id) => byId.has(id)),
  'Use the LongMemEval-S cleaned dataset with all 60 probe IDs.',
);
save(
  join(OUT, 'probe60_data.json'),
  ids.map((id) => byId.get(id)),
);
