import assert from 'node:assert/strict';
import test from 'node:test';
import { parseModelCatalog } from '@hi-harness/contracts';
import { createRuntimeModelSettings } from '../../packages/runtime/dist/index.js';

test('OpenAI data takes precedence and keeps sorted unique IDs', () => {
  assert.deepEqual(
    parseModelCatalog({
      data: [{ id: 'z' }, { id: 'a', display_name: 'Alpha' }, { id: 'z' }],
      models: [{ slug: 'ignored' }],
    }),
    [
      { id: 'a', name: 'Alpha' },
      { id: 'z', name: 'z' },
    ],
  );
  assert.deepEqual(parseModelCatalog({ data: [], models: [{ slug: 'ignored' }] }), []);
});

test('Codex slugs are trimmed, validated and deduplicated independently of labels', () => {
  assert.deepEqual(
    parseModelCatalog({
      models: [
        null,
        {},
        { id: 'wrong-field' },
        { slug: '  ' },
        { slug: 42 },
        { slug: 'invalid\nslug' },
        { slug: 'x'.repeat(257) },
        { slug: ' z ' },
        { slug: 'a', display_name: '  ' },
        { slug: 'b', display_name: 12 },
        { slug: 'c', display_name: 'x'.repeat(257) },
        { slug: 'z', display_name: ' Zeta ' },
        { slug: 'z', display_name: 'Other' },
        { slug: 'd', display_name: 'Zeta' },
      ],
    }),
    [
      { id: 'a', name: 'a' },
      { id: 'b', name: 'b' },
      { id: 'c', name: 'c' },
      { id: 'd', name: 'Zeta' },
      { id: 'z', name: 'Zeta' },
    ],
  );
  assert.deepEqual(parseModelCatalog({ models: [] }), []);
});

test('malformed catalogs fail without echoing the upstream payload', () => {
  for (const payload of [
    null,
    [],
    {},
    { models: {} },
    { data: [null] },
    { data: [{ id: 42 }] },
    { models: [{ slug: null }, { slug: ' ' }] },
  ])
    assert.throws(() => parseModelCatalog(payload), {
      code: 'unavailable',
      message: 'Invalid model catalog',
    });
});

test('official GPT discovery still filters by ID and handles invalid JSON', async (t) => {
  const settings = createRuntimeModelSettings({ providers: [] });
  t.after(() => settings.close());
  const credential = { apiKey: 'fixture' };
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      data: [{ id: 'gpt-image-1' }, { id: 'other' }, { id: 'gpt-5.4-mini' }],
    }),
  );
  assert.deepEqual(await settings.api.discoverGptModels({}, credential), ['gpt-5.4-mini']);
  fetch.mock.mockImplementation(async () => new Response('not JSON'));
  await assert.rejects(settings.api.discoverGptModels({}, credential), {
    code: 'unavailable',
    message: 'Invalid model catalog',
  });
});
