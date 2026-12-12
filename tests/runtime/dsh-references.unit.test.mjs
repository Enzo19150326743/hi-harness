import assert from 'node:assert/strict';
import test from 'node:test';
import { dshReferences } from '../../packages/runtime/dist/index.js';

test('dshReferences caps search pagination and respects AbortSignal', async () => {
  let calls = 0;
  const fakeHarness = {
    async searchHistory({ cursor } = {}) {
      calls += 1;
      const page = Number(cursor?.replace('p', '') ?? '1');
      return {
        items: [],
        nextCursor: page < 20 ? `p${page + 1}` : undefined,
      };
    },
  };

  const provider = dshReferences('dsh-1', async () => fakeHarness, { maxSearchPages: 3 });
  const first = await provider.list('nonexistent');
  assert.equal(calls, 3);
  assert.deepEqual(first, { items: [], nextCursor: 'p4' });

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    provider.list('nonexistent', first.nextCursor, { signal: controller.signal }),
    {
      name: 'AbortError',
    },
  );
  assert.equal(calls, 3);
});
