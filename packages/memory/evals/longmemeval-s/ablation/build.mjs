import { selected, open, pathFor } from './fixture.mjs';
import { save, read, workers } from './common.mjs';
import { existsSync } from 'node:fs';
const source = process.argv.includes('--generated')
  ? 'generated'
  : process.argv.includes('--base')
    ? 'base'
    : 'raw';
async function build(q) {
  const done = pathFor(q, source + '-done.json');
  if (existsSync(done)) return;
  const start = performance.now();
  const db = await open(q, source);
  try {
    await db.raw();
    if (source === 'generated') {
      const notes = read(pathFor(q, 'notes.json'));
      for (const doc of notes.docs) await db.upsert(doc);
    }
    const state = await db.drain();
    console.log('complete', q.question_id, source, state.graph?.readyDocuments, state.jobs);
    save(done, { state, ms: Math.round(performance.now() - start) });
  } finally {
    await db.close();
  }
}
await workers(
  selected().map((q) => () => build(q)),
  Number(process.env.WORKERS || 2),
);
