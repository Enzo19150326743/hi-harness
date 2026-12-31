import {
  createMemoryGenerationProjection,
  createLlmMemoryModel,
  createMemoryService as createGenerationService,
} from '../../../dist/generation.js';
import { selected, select, open, pathFor, model, graphCall } from './fixture.mjs';
import { save, date, workers } from './common.mjs';
import { existsSync } from 'node:fs';
async function generate(q) {
  const path = pathFor(q, 'notes.json');
  if (existsSync(path)) return;
  const db = await open(q, 'notes');
  try {
    const projection = createMemoryGenerationProjection(db.manager, db.store);
    const llm = createLlmMemoryModel({
      resolve: async () => ({ kind: 'settings', settings: { model } }),
      complete: (_, req) => graphCall(q, 'notes', req),
    });
    const generation = createGenerationService(db.manager, llm, {
      recallProjection: projection,
      now: () => Date.parse(date(q.question_date)),
    });
    const sessions = select(q).map(({ id, turns, time }) => ({
      conversationId: id,
      messages: turns.map((t, i) => ({
        sourceId: id + ':' + i,
        conversationId: id,
        role: t.role === 'assistant' ? 'assistant' : 'user',
        sourceTime: time,
        receivedAt: time,
        timezone: 'UTC',
        text: t.content,
        origin: 'session',
        preferenceEligible: t.role === 'user',
      })),
    }));
    const start = performance.now();
    const result = await generation.generate(db.ctx, {
      environment: {
        now: sessions.at(-1).messages.at(-1).sourceTime,
        timezone: 'UTC',
        user: 'user',
        goals: [],
      },
      events: [],
      sessions,
    });
    await db.drain();
    const list = await db.store.list(db.ctx, { limit: 200 });
    if (list.nextCursor) throw Error('Projection exceeds page limit');
    const docs = [];
    for (const { memoryId } of list.items) {
      const doc = await db.store.get(db.ctx, memoryId);
      if (doc.status !== 'active' || !memoryId.startsWith('generated:')) continue;
      const { content, source, tags, title, format, type, evidenceConfidence } = doc;
      docs.push({
        memoryId,
        content,
        source,
        tags,
        title,
        format,
        type: type ?? undefined,
        evidenceConfidence,
      });
    }
    console.log('generated', q.question_id, result.created, docs.length);
    save(path, { docs, created: result.created, ms: Math.round(performance.now() - start) });
  } finally {
    await db.close();
  }
}
await workers(
  selected().map((q) => async () => {
    try {
      await generate(q);
    } catch (e) {
      console.error('FAIL', q.question_id, e.message, e.stack?.split('\n')[1]);
      process.exitCode = 1;
    }
  }),
  Number(process.env.WORKERS || 1),
);
