import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { readFavorites, isFavorite, toggleFavorite, useModelFavorites } from './model-favorites.js';
const entry = { profileId: 'p', modelKey: 'x', kind: 'codex', name: 'Example', addedAt: 1 };
test('favorites deduplicate per profile and tolerate corrupt or stale storage', () => {
  assert.deepEqual(readFavorites('{bad'), []);
  const entries = readFavorites(JSON.stringify([null, {}, entry, entry]));
  assert.deepEqual(entries, [entry]);
  const other = { ...entry, profileId: 'other' };
  assert.equal(isFavorite(entries, other), false);
  assert.deepEqual(toggleFavorite(toggleFavorite(entries, other), entry), [other]);
});
test('favorites persist per identity and update mounted composers together', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  const data = new Map<string, string>();
  Object.assign(globalThis, {
    window,
    document,
    Event: window.Event,
    localStorage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(() => act(() => root.unmount()));
  let favorites: ReturnType<typeof useModelFavorites>;
  function Composer({ identity }: { identity: string }) {
    favorites = useModelFavorites(identity);
    return String(favorites.entries.length);
  }
  const render = (identity: string) =>
    act(() => root.render([1, 2].map((key) => createElement(Composer, { key, identity }))));
  await render('alice');
  await act(() => favorites.toggle(entry));
  assert.equal(document.body.textContent, '11');
  assert.deepEqual(readFavorites(data.get('hh.desktop.model-favorites.v1:alice')!), [entry]);
  await render('bob');
  assert.equal(document.body.textContent, '00');
  await render('alice');
  assert.equal(document.body.textContent, '11');
});
