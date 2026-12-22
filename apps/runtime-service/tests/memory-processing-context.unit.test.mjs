import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryProcessing } from '../dist/bootstrap/memory/memory-processing.js';

const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'g' },
  principalId: 'a',
  requestId: 'r',
  traceId: 'r',
};

function createInMemoryStorage() {
  const tables = new Map();
  const table = (name) => {
    let map = tables.get(name);
    if (!map) {
      map = new Map();
      tables.set(name, map);
    }
    return map;
  };
  return {
    tables,
    transaction: async (_context, operation) =>
      operation({
        get: async (collection, id) => table(collection).get(id) ?? null,
        list: async (collection) => ({ items: [...table(collection).values()] }),
        put: async (collection, { id, expectedRevision, value }) => {
          const current = table(collection).get(id);
          assert.equal(expectedRevision, current?.revision ?? null);
          const row = { id, revision: (current?.revision ?? 0) + 1, value };
          table(collection).set(id, row);
          return row;
        },
        delete: async (collection, id) => {
          table(collection).delete(id);
        },
      }),
  };
}

test('incremental session generation attaches read-only prior turns before batchedSeq via conversations.snapshot', async () => {
  const storage = createInMemoryStorage();
  const past = new Date(Date.now() - 20 * 60_000).toISOString();
  await storage.transaction(context, async (tx) => {
    await tx.put('memory-processing', {
      id: 'current',
      expectedRevision: null,
      value: {
        cursor: 'c1',
        conversations: {
          'conv-1': {
            batchedSeq: 2,
            lastSeq: 3,
            lastAt: Date.now() - 20 * 60_000,
            windowStartedAt: Date.now() - 20 * 60_000,
            oldestEventAt: null,
            queries: 1,
            eventCount: 0,
          },
        },
      },
    });
  });

  const capturedRequests = [];
  let doneResolve;
  const generatedOnce = new Promise((resolve) => {
    doneResolve = resolve;
  });

  const snapshotCalls = [];
  const processing = createMemoryProcessing({
    storage,
    model: {
      model: 'test-model',
      contextWindow: 128_000,
      async generate(_ctx, request) {
        capturedRequests.push(request);
        doneResolve();
        return { output: [] };
      },
    },
    conversations: {
      changes: async () => ({ cursor: 'c1', changes: [], hasMore: false }),
      syncCursor: async () => 'c1',
      list: async () => [],
      get: async () => ({ conversationId: 'conv-1' }),
      history: async (_ctx, _id, query) => {
        assert.equal(query.afterSeq, 2);
        return {
          items: [
            {
              messageId: 'm3',
              conversationId: 'conv-1',
              seq: 3,
              role: 'user',
              text: '把上线时间改到周五吧。',
              createdAt: past,
            },
          ],
        };
      },
      snapshot: async (_ctx, id, options) => {
        snapshotCalls.push({ id, options });
        return {
          cursor: 'c1',
          conversations: [{ conversationId: 'conv-1' }],
          turns: [],
          messages: [
            {
              messageId: 'm0',
              conversationId: 'conv-1',
              seq: 1,
              role: 'system',
              text: 'internal status',
              createdAt: past,
            },
            {
              messageId: 'm1',
              conversationId: 'conv-1',
              seq: 1,
              role: 'user',
              text: '我们在讨论北辰项目的上线排期。',
              createdAt: past,
            },
            {
              messageId: 'm2',
              conversationId: 'conv-1',
              seq: 2,
              role: 'assistant',
              text: '收到，目前是下周三。',
              createdAt: past,
            },
          ],
        };
      },
    },
  });

  processing.resume(context);
  await generatedOnce;
  await processing.close();

  assert.equal(snapshotCalls.length, 1);
  assert.equal(snapshotCalls[0].id, 'conv-1');
  assert.equal(snapshotCalls[0].options.beforeSeq, 3);
  assert.equal(snapshotCalls[0].options.includeRunDetails, false);
  assert.equal(capturedRequests.length, 1);
  assert.deepEqual(
    capturedRequests[0].sessions.map((s) => s.sourceId),
    ['message:m3'],
  );
  assert.deepEqual(
    capturedRequests[0].sessionContext?.map((s) => s.sourceId),
    ['message:m1', 'message:m2'],
  );
});

test('incremental session lookback pages backwards past system and transcriptOnly records with includeRunDetails: false', async () => {
  const storage = createInMemoryStorage();
  const past = new Date(Date.now() - 20 * 60_000).toISOString();
  await storage.transaction(context, async (tx) => {
    await tx.put('memory-processing', {
      id: 'current',
      expectedRevision: null,
      value: {
        cursor: 'c1',
        conversations: {
          'conv-paged': {
            batchedSeq: 26,
            lastSeq: 27,
            lastAt: Date.now() - 20 * 60_000,
            windowStartedAt: Date.now() - 20 * 60_000,
            oldestEventAt: null,
            queries: 1,
            eventCount: 0,
          },
        },
      },
    });
  });

  const capturedRequests = [];
  let doneResolve;
  const generatedOnce = new Promise((resolve) => {
    doneResolve = resolve;
  });

  const snapshotCalls = [];
  const processing = createMemoryProcessing({
    storage,
    model: {
      model: 'test-model',
      contextWindow: 128_000,
      async generate(_ctx, request) {
        capturedRequests.push(request);
        doneResolve();
        return { output: [] };
      },
    },
    conversations: {
      changes: async () => ({ cursor: 'c1', changes: [], hasMore: false }),
      syncCursor: async () => 'c1',
      list: async () => [],
      get: async () => ({ conversationId: 'conv-paged' }),
      history: async () => ({
        items: [
          {
            messageId: 'm27',
            conversationId: 'conv-paged',
            seq: 27,
            role: 'user',
            text: '改到周六吧。',
            createdAt: past,
          },
        ],
      }),
      snapshot: async (_ctx, id, options) => {
        snapshotCalls.push({ id, options });
        assert.equal(options.includeRunDetails, false);
        if (options.beforeSeq === 27) {
          // Page 1: 24 non-memory system/transcriptOnly entries right before batchedSeq
          return {
            cursor: 'c1',
            hasEarlier: true,
            conversations: [{ conversationId: 'conv-paged' }],
            turns: [],
            messages: Array.from({ length: 24 }, (_, idx) => ({
              messageId: `sys-${idx + 3}`,
              conversationId: 'conv-paged',
              seq: idx + 3,
              role: idx % 2 === 0 ? 'system' : 'assistant',
              transcriptOnly: idx % 2 === 1,
              text: `noise-${idx}`,
              createdAt: past,
            })),
          };
        }
        // Page 2: real prior user/assistant turns
        return {
          cursor: 'c1',
          hasEarlier: false,
          conversations: [{ conversationId: 'conv-paged' }],
          turns: [],
          messages: [
            {
              messageId: 'm1',
              conversationId: 'conv-paged',
              seq: 1,
              role: 'user',
              text: '北辰项目计划周五评审。',
              createdAt: past,
            },
            {
              messageId: 'm2',
              conversationId: 'conv-paged',
              seq: 2,
              role: 'assistant',
              text: '好的，记下周五评审。',
              createdAt: past,
            },
          ],
        };
      },
    },
  });

  processing.resume(context);
  await generatedOnce;
  await processing.close();

  assert.equal(snapshotCalls.length, 2);
  assert.equal(snapshotCalls[0].options.beforeSeq, 27);
  assert.equal(snapshotCalls[1].options.beforeSeq, 3);
  assert.deepEqual(
    capturedRequests[0].sessionContext?.map((s) => s.sourceId),
    ['message:m1', 'message:m2'],
  );
});
