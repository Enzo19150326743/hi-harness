import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createMemoryService } from '../../packages/memory/dist/generation.js';

const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'pa' },
  principalId: 'owner',
  requestId: 'r',
  traceId: 'r',
};
const now = '2026-11-17T12:00:00+08:00';
const input = {
  environment: {
    now,
    timezone: 'Asia/Shanghai',
    user: '合成用户',
    goals: ['完成星轨验收'],
    enterpriseContext: '用户负责星轨服务。',
  },
  events: [
    {
      sourceId: 'event-1',
      role: 'event',
      origin: 'event',
      text: '星轨有待跟进的验收进展。',
      sourceTime: now,
      receivedAt: now,
      timezone: 'Asia/Shanghai',
    },
  ],
  sessions: [],
};
const fact = (source) => ({
  key: 'fact',
  type: 'observation',
  title: '星轨验收进展',
  content: source.text,
  evidence: [{ sourceId: source.sourceId, quote: source.text }],
  certainty: 'reported',
  applicability: 'user',
  originalTime: null,
  occurredAt: null,
  validFrom: null,
  validTo: null,
  uncertainty: null,
});
for (const [relevance, usefulness, value] of [
  [27, 28, 69],
  [28, 28, 70],
]) {
  test(`legacy observation score ${value} is auditable but does not gate admission`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-memory-importance-'));
    const storage = await openSqliteStorage({ dataRoot: root });
    t.after(async () => {
      await storage.close();
      await rm(root, { recursive: true, force: true });
    });
    const importance = { relevance, usefulness, reason: '与当前验收目标有关。' };
    const service = createMemoryService(storage, {
      model: 'fixture',
      contextWindow: 128000,
      async generate(_context, request) {
        if (request.adjudication) {
          const { properties } = request.outputSchema;
          assert.equal(properties.preference.type, 'null');
          assert.equal(properties.mergedExperience.type, 'null');
          assert.ok(properties.relation.enum.includes('support'));
        }
        return {
          output: request.adjudication
            ? {
                decision: 'keep',
                previousId: null,
                conflictMemoryIds: [],
                mergedExperience: null,
                reason: '证据支持。',
                importance,
              }
            : { memories: [fact(request.events[0])], supersede: [], conflicts: [], promote: [] },
        };
      },
    });
    const result = await service.generate(context, input);
    assert.equal(result.created, 1);
    const batches = await storage.transaction(context, (tx) =>
      tx.list('memory-batches', { limit: 1 }),
    );
    const audit = batches.items[0].value.decisions.assessments[0];
    assert.deepEqual(audit.importance, { ...importance, value });
    assert.equal(audit.decision, 'keep');
  });
}
