import assert from 'node:assert/strict';
import test from 'node:test';
import { compileMemoryInjection } from '../dist/bootstrap/memory/memory-context.js';

const context = {
  scope: { tenantId: 't', accountId: 'a', agentId: 'g' },
  principalId: 'a',
  requestId: 'r',
  traceId: 'r',
};

test('compileMemoryInjection returns display summaries for emitted memories and strips generated prefix', async () => {
  const longContent = 'RSI stands for Recursive Self-Improvement. '.repeat(8);
  const first = await compileMemoryInjection(context, {
    query: 'What is RSI?',
    now: '2026-12-11T09:00:00Z',
    recalls: [
      {
        source: 'pa',
        partial: false,
        items: [
          {
            memoryId: 'generated:mem-rsi',
            title: 'RSI definition',
            content: longContent,
            occurredAt: '2026-12-09',
            confidence: 0.92,
          },
          {
            memoryId: 'doc-plain',
            content: 'Plain local document note.',
            confidence: 0.85,
          },
        ],
      },
      {
        source: 'remote',
        partial: false,
        items: [
          {
            readPath: 'memory/notes.md',
            title: 'Remote note',
            content: 'Line one\n\nLine two',
            occurredAt: '2026-12-01',
            confidence: 0.8,
          },
        ],
      },
    ],
  });

  assert.equal(first.recalledMemories.length, 3);
  assert.deepEqual(first.initialRecalledMemories, first.recalledMemories);

  const [generatedItem, plainItem, remoteItem] = first.recalledMemories;
  assert.equal(generatedItem.source, 'local');
  assert.equal(generatedItem.memoryId, 'mem-rsi');
  assert.equal(generatedItem.path, 'local/generated:mem-rsi');
  assert.equal(generatedItem.title, 'RSI definition');
  assert.equal(generatedItem.occurredAt, '2026-12-09');
  assert.ok(generatedItem.excerpt.endsWith('…'));
  assert.equal(Array.from(generatedItem.excerpt).length, 161);

  assert.equal(plainItem.source, 'local');
  assert.equal(plainItem.memoryId, undefined);
  assert.equal(plainItem.path, 'local/doc-plain');
  assert.equal(plainItem.excerpt, 'Plain local document note.');

  assert.equal(remoteItem.source, 'remote');
  assert.equal(remoteItem.memoryId, undefined);
  assert.equal(remoteItem.path, 'remote/memory/notes.md');
  assert.equal(remoteItem.excerpt, 'Line one Line two');

  // Within the conversation sliding window, repeated memories are suppressed for both
  // continuation and fresh-session initial inputs until the window expires or compacts.
  const second = await compileMemoryInjection(context, {
    query: 'What is RSI?',
    now: '2026-12-11T09:05:00Z',
    previous: first.window,
    recalls: [
      {
        source: 'pa',
        partial: false,
        items: [
          {
            memoryId: 'generated:mem-rsi',
            title: 'RSI definition',
            content: longContent,
            occurredAt: '2026-12-09',
            confidence: 0.92,
          },
        ],
      },
    ],
  });
  assert.deepEqual(second.recalledMemories, []);
  assert.deepEqual(second.initialRecalledMemories, []);

  // Once the time window (>30m) elapses, the memory ages out and can be recalled again.
  const expired = await compileMemoryInjection(context, {
    query: 'What is RSI?',
    now: '2026-12-11T09:31:00Z',
    previous: second.window,
    recalls: [
      {
        source: 'pa',
        partial: false,
        items: [
          {
            memoryId: 'generated:mem-rsi',
            title: 'RSI definition',
            content: longContent,
            occurredAt: '2026-12-09',
            confidence: 0.92,
          },
        ],
      },
    ],
  });
  assert.equal(expired.recalledMemories.length, 1);
  assert.equal(expired.recalledMemories[0].memoryId, 'mem-rsi');
  assert.deepEqual(expired.initialRecalledMemories, expired.recalledMemories);
});
