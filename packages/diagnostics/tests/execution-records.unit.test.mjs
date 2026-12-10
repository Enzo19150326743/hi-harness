import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { collectRecords } from '../dist/records.js';

const range = { from: '2026-11-05T03:14:00.000Z', to: '2026-11-05T03:16:00.000Z' };

function fixture({ runCount, missing = new Set(), runText = '', batchError }) {
  const executionReads = [];
  const chunks = { decisions: [], executions: [] };
  let streamed = 0;
  let scansClosed = 0;
  const tx = {
    async *diagnosticRows(collection, selection) {
      assert.deepEqual(selection, range);
      if (collection !== 'conversation-run-details') return;
      try {
        for (let index = 1; index <= runCount; index++) {
          streamed++;
          const id = `run-${index}`;
          yield {
            id,
            value: {
              run: { runId: id, text: runText },
              session: { sessionId: 'session' },
              events: [{ type: 'run.failed' }],
            },
          };
        }
      } finally {
        scansClosed++;
      }
    },
    async conversationRows(query) {
      assert.deepEqual(query, { kind: query.kind, ...range });
      return query.kind === 'messages'
        ? [{ id: 'message', value: { conversationId: 'main', text: 'Question' } }]
        : [{ id: 'work', value: { view: { conversationId: 'main' }, phase: 'done' } }];
    },
    async getMany(collection, ids) {
      if (collection === 'conversation-views') {
        assert.deepEqual(ids, ['main']);
        return [{ id: 'main', value: { conversationId: 'main', title: 'Main' } }];
      }
      assert.equal(collection, 'conversation-executions');
      executionReads.push([...ids]);
      if (batchError) throw batchError;
      return ids
        .filter((id) => !missing.has(id))
        .map((id) => ({ id, value: { runId: id, phase: 'recorded' } }));
    },
    async get() {
      assert.fail('collectRecords should not read execution ledger one entry at a time');
    },
  };
  const write = async (chunk, kind) => chunks[kind].push(chunk);
  const executions = () => chunks.executions.join('').trim().split('\n').map(JSON.parse);
  return {
    tx,
    executionReads,
    executions,
    write,
    streamed: () => streamed,
    scansClosed: () => scansClosed,
  };
}

test('run details retain order and each existing ledger appears immediately after its run', async () => {
  const missing = new Set(['run-64', 'run-65', 'run-130']);
  const f = fixture({ runCount: 130, missing });
  assert.deepEqual(await collectRecords(f.tx, range, f.write), { decisions: 0, executions: 260 });
  assert.deepEqual(
    f.executionReads.map((ids) => ids.length),
    [64, 64, 2],
  );
  assert.deepEqual(
    f.executionReads.flat(),
    Array.from({ length: 130 }, (_, i) => `run-${i + 1}`),
  );

  const rows = f.executions();
  assert.deepEqual(
    rows.slice(0, 3).map(({ collection, id }) => [collection, id]),
    [
      ['conversation-messages', 'message'],
      ['conversation-work', 'work'],
      ['conversation-views', 'main'],
    ],
  );
  let index = 3;
  for (const id of f.executionReads.flat()) {
    assert.deepEqual(rows[index++], {
      collection: 'conversation-run-details',
      id,
      value: {
        run: { runId: id, text: '' },
        session: { sessionId: 'session' },
        events: [{ type: 'run.failed' }],
      },
    });
    if (!missing.has(id))
      assert.deepEqual(rows[index++], {
        collection: 'conversation-executions',
        id,
        value: { runId: id, phase: 'recorded' },
      });
  }
  assert.equal(index, rows.length);
});

for (const [runCount, batchLengths] of [
  [0, []],
  [1, [1]],
  [64, [64]],
  [128, [64, 64]],
]) {
  test(`a range with ${runCount} runs reads no empty batch`, async () => {
    const f = fixture({ runCount });
    assert.deepEqual(await collectRecords(f.tx, range, f.write), {
      decisions: 0,
      executions: 3 + runCount * 2,
    });
    assert.deepEqual(
      f.executionReads.map((ids) => ids.length),
      batchLengths,
    );
    assert.equal(f.scansClosed(), 1);
  });
}

test('a blocked archive write pauses the streamed run scan at the batch boundary', async () => {
  const f = fixture({ runCount: 65, runText: 'x'.repeat(64 * 1024) });
  const firstWrite = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let writes = 0;
  const collected = collectRecords(f.tx, range, async (chunk, kind) => {
    if (++writes === 1) {
      firstWrite.resolve();
      await resume.promise;
    }
    await f.write(chunk, kind);
  });

  try {
    await Promise.race([
      firstWrite.promise,
      collected.then(() => assert.fail('expected the collector to wait for the first write')),
    ]);
    await setImmediate();
    assert.equal(f.streamed(), 64);
    assert.equal(f.executionReads.length, 1);
  } finally {
    resume.resolve();
    await collected;
  }
  assert.deepEqual(
    f.executionReads.map((ids) => ids.length),
    [64, 1],
  );
  assert.equal(f.streamed(), 65);
  assert.equal(f.scansClosed(), 1);
});

test('a ledger read failure stops streaming and propagates the original error', async () => {
  const failure = new Error('execution ledger read failed');
  const f = fixture({ runCount: 130, batchError: failure });
  await assert.rejects(collectRecords(f.tx, range, f.write), (error) => error === failure);
  assert.equal(f.executionReads.length, 1);
  assert.equal(f.streamed(), 64);
  assert.equal(f.scansClosed(), 1);
});
