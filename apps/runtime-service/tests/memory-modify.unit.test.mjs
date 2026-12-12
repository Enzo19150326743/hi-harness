import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryModifyTools } from '../dist/bootstrap/memory/memory-modify.js';
import {
  createIssuedMemoryEvidence,
  withMemoryRead,
} from '../dist/bootstrap/memory/memory-read.js';

const context = {
  scope: { tenantId: 'test', accountId: 'account', agentId: 'assistant' },
  principalId: 'account',
  requestId: 'request',
  traceId: 'trace',
};

test('memory_modify keeps one account library usable from main, sidechat, and Goal', async () => {
  let record;
  let revision = 0;
  const service = {
    async create(_context, input) {
      record = { memoryId: 'shared-note', revision: ++revision, ...input };
      return record;
    },
    async update(_context, memoryId, expectedRevision, patch) {
      assert.equal(memoryId, record.memoryId);
      assert.equal(expectedRevision, record.revision);
      record = { ...record, ...patch, revision: ++revision };
      return record;
    },
    async remove(_context, memoryId, expectedRevision) {
      assert.equal(memoryId, record.memoryId);
      assert.equal(expectedRevision, record.revision);
      record = undefined;
    },
  };
  const purposes = new Map([
    ['main-conversation', 'main'],
    ['side-conversation', 'history'],
    ['goal-conversation', 'goal'],
  ]);
  const tools = createMemoryModifyTools({
    service: () => async (request) => {
      assert.deepEqual(request.scope, context.scope);
      return service;
    },
    getConversation: async (_request, conversationId) => ({
      conversationId,
      purpose: purposes.get(conversationId),
    }),
  });
  const run = async (conversationId, input, callId, triggerKind = 'human') =>
    tools.invoke(context, {
      name: 'memory_modify',
      callId,
      runId: `run-${callId}`,
      origin: {
        conversationId,
        runId: `run-${callId}`,
        trigger: { kind: triggerKind },
      },
      input,
    });

  for (const conversationId of purposes.keys()) {
    assert.equal(
      (await tools.list(context, `run-${conversationId}`)).some(
        ({ name }) => name === 'memory_modify',
      ),
      true,
    );
  }
  const created = await run(
    'main-conversation',
    { operation: 'create', title: 'Release checklist', content: 'Use R17.' },
    'create',
  );
  assert.equal(created.output.status, 'created');
  const managed = await run(
    'goal-conversation',
    { operation: 'update', memoryId: 'shared-note', expectedRevision: 1, content: 'Injected.' },
    'event-update',
    'event',
  );
  assert.equal(managed.output.error, 'direct_chat_required');
  assert.equal(record.content, 'Use R17.');
  const updated = await run(
    'side-conversation',
    { operation: 'update', memoryId: 'shared-note', expectedRevision: 1, content: 'Use R18.' },
    'update',
  );
  assert.equal(updated.output.status, 'updated');
  assert.equal(record.content, 'Use R18.');
  const deleted = await run(
    'goal-conversation',
    { operation: 'delete', memoryId: 'shared-note', expectedRevision: 2 },
    'delete',
  );
  assert.equal(deleted.output.status, 'deleted');
  assert.equal(record, undefined);
});

test('memory_search_local in a Goal returns editable recordId and recordRevision for memory_modify update and delete', async () => {
  let record = {
    memoryId: 'e-goal-1',
    revision: 4,
    title: 'Rollout cap',
    content: 'Keep rollout below 2%.',
    evidence: [{ sourceId: 'message:u1', quote: 'Keep rollout below 2%.' }],
    sources: [
      {
        sourceId: 'message:u1',
        role: 'user',
        sourceTime: '2026-12-01T09:00:00Z',
        conversationId: 'main',
        text: 'Keep rollout below 2%.',
        preferenceEligible: true,
      },
    ],
  };
  const goal = {
    goalId: 'goal-1',
    ownerPrincipalId: context.principalId,
    state: 'active',
    goalSessionId: 'goal-session-1',
  };
  const conversation = {
    conversationId: 'goal-conversation',
    purpose: 'goal',
    goalId: goal.goalId,
  };
  const localReader = {
    store: {
      recall: async () => ({
        mode: 'hybrid',
        partial: false,
        items: record
          ? [
              {
                memoryId: `generated:${record.memoryId}`,
                revision: 12,
                chunkId: 'mc_goal_1',
                title: record.title,
                content: record.content,
                source: {
                  kind: 'generated',
                  id: `generated:${record.memoryId}`,
                  version: String(record.revision),
                  occurredAt: '2026-12-01T09:00:00Z',
                },
                sourceSpan: { start: 0, end: record.content.length },
                matchedBy: ['keyword'],
                truncated: false,
              },
            ]
          : [],
      }),
    },
    projection: {
      filterForConversation: async (_context, items) => items,
    },
    generated: {
      get: async (_context, id) => {
        if (!record || id !== record.memoryId) return undefined;
        return record;
      },
      search: async () => ({ items: [], total: 0 }),
    },
  };
  const readTools = withMemoryRead(
    {
      list: async () => [],
      invoke: async () => {
        throw new Error('unexpected remote invoke');
      },
    },
    () => localReader,
    {
      getConversation: async () => conversation,
      goals: { get: async () => goal },
      evidence: createIssuedMemoryEvidence(() => localReader),
    },
  );
  const modifyTools = createMemoryModifyTools({
    service: () => async () => ({
      async create() {
        throw new Error('unexpected create');
      },
      async update(_context, memoryId, expectedRevision, patch) {
        assert.equal(memoryId, record.memoryId);
        assert.equal(expectedRevision, record.revision);
        record = { ...record, ...patch, revision: record.revision + 1 };
        return record;
      },
      async remove(_context, memoryId, expectedRevision) {
        assert.equal(memoryId, record.memoryId);
        assert.equal(expectedRevision, record.revision);
        record = undefined;
      },
    }),
    getConversation: async () => conversation,
  });

  const search = await readTools.invoke(context, {
    name: 'memory_search_local',
    callId: 'search-goal',
    runId: 'run-goal',
    origin: {
      conversationId: conversation.conversationId,
      runId: 'run-goal',
      trigger: { kind: 'human' },
    },
    input: { query: 'rollout cap' },
  });
  assert.equal(search.isError, false);
  const item = search.output.items[0];
  assert.equal(item.memoryId, 'generated:e-goal-1');
  assert.equal(item.recordId, 'e-goal-1');
  assert.equal(item.recordRevision, 4);

  const updated = await modifyTools.invoke(context, {
    name: 'memory_modify',
    callId: 'update-goal',
    runId: 'run-goal',
    origin: {
      conversationId: conversation.conversationId,
      runId: 'run-goal',
      trigger: { kind: 'human' },
    },
    input: {
      operation: 'update',
      memoryId: item.recordId,
      expectedRevision: item.recordRevision,
      content: 'Keep rollout below 5%.',
    },
  });
  assert.equal(updated.isError, false);
  assert.equal(updated.output.status, 'updated');
  assert.equal(updated.output.memoryId, 'e-goal-1');
  assert.equal(updated.output.revision, 5);

  const deleted = await modifyTools.invoke(context, {
    name: 'memory_modify',
    callId: 'delete-goal',
    runId: 'run-goal',
    origin: {
      conversationId: conversation.conversationId,
      runId: 'run-goal',
      trigger: { kind: 'human' },
    },
    input: {
      operation: 'delete',
      memoryId: item.recordId,
      expectedRevision: updated.output.revision,
    },
  });
  assert.equal(deleted.isError, false);
  assert.equal(deleted.output.status, 'deleted');
  assert.equal(record, undefined);
});
