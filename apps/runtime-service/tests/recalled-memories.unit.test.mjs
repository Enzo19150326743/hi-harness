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

test('direct Main checks receipts per excerpt while automatic work keeps its conversation window', async () => {
  const items = ['invoice', 'contract', 'review'].map((content) => ({
    content,
    memoryId: content,
    confidence: 0.93,
  }));
  const recall = (previous, memoryEpoch, hits = items) =>
    compileMemoryInjection(context, {
      query: 'Compare projects',
      previous,
      memoryEpoch,
      recalls: [{ source: 'pa', partial: false, items: hits }],
    });
  const first = await recall(undefined, null);
  const previous = {
    turn: first.window.turn,
    entries: first.window.entries.map((item, i) =>
      i === 2 ? item : { ...item, memoryEpoch: ['one', 'two'][i] },
    ),
  };
  const automatic = await recall(previous, undefined);
  assert.deepEqual(automatic.recalledMemories, []);
  assert.equal(automatic.requiredMemoryEpoch, undefined);
  const direct = await recall(automatic.window, 'two');
  assert.deepEqual(
    direct.recalledMemories.map((item) => item.excerpt),
    ['invoice', 'review'],
  );
  assert.equal(direct.requiredMemoryEpoch, 'two');
  assert.equal(direct.window.entries.find(({ memoryEpoch }) => memoryEpoch === 'two').turn, 1);
  assert.deepEqual((await recall(direct.window, undefined)).recalledMemories, []);
  // A cold lookup must never recover deleted, excluded, or rejected text from the window.
  const cold = await recall(previous, null, [
    { ...items[0], content: 'updated invoice' },
    { ...items[1], confidence: 0 },
  ]);
  assert.deepEqual(
    cold.recalledMemories.map((item) => item.excerpt),
    ['updated invoice'],
  );
  assert.equal(cold.requiredMemoryEpoch, undefined);
  assert.equal((await recall(first.window, null)).recalledMemories.length, 3);
});
