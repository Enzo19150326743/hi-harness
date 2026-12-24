import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chatReferenceSources,
  createReferenceSessionReader,
  loadReferencePages,
  loadReferenceLibrary,
  referenceGroups,
  referenceMenuState,
} from './session-reference-pages.js';
const sources = [
  { id: 'codex', label: 'Codex', iconUrl: '/codex.png' },
  { id: 'archive', label: 'archive', iconUrl: '/archive.png' },
];

test('native references work across profiles while private plugin sources stay scoped', () => {
  const shared = { ...sources[1]!, profileId: 'other', crossProfile: true };
  const current = { id: 'current', label: 'Pi', profileId: 'pi' };
  const scoped = { id: 'private', label: 'Private', profileId: 'other' };
  assert.deepEqual(chatReferenceSources([shared, scoped, sources[0]!, current], 'pi'), [
    current,
    sources[0],
    shared,
  ]);
});

test('an unavailable source cannot hide successful sources, and failed next pages preserve existing data and cursor', async () => {
  const pages = await loadReferencePages(sources, '', async ({ sourceId }) => {
    if (sourceId === 'archive') throw Error('not_connected');
    return { items: [{ id: 'one', title: 'available' }], nextCursor: 'cursor' };
  });
  assert.equal(referenceGroups(pages).flatMap((group) => group.items).length, 1);
  assert.equal(pages[1]!.failure, 'not_connected');
  const next = await loadReferencePages(
    sources,
    '',
    async () => {
      throw Error('network');
    },
    pages,
  );
  assert.deepEqual(
    referenceGroups(next).map((group) => group.items),
    referenceGroups(pages).map((group) => group.items),
  );
  assert.equal(next[0]!.nextCursor, 'cursor');
  assert.equal(next[0]!.failure, 'unknown');
});

test('warmed first pages deduplicate opening, expire and never cross identity or cache searches', async (t) => {
  let scope = 'account-a';
  let calls = 0;
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const read = createReferenceSessionReader(
    async () => {
      calls++;
      await gate;
      return { items: [{ id: String(calls), title: scope }] };
    },
    () => scope,
  );
  const input = { sourceId: 'archive:one', query: '' };
  const warming = read(input);
  assert.equal(read(input), warming, 'opening shares the pending warmup');
  assert.equal(calls, 1);
  release();
  await warming;
  assert.equal(read(input), warming, 'reopening reuses the ready first page');
  await read({ ...input, query: 'new search' });
  await read({ ...input, query: 'new search' });
  assert.equal(calls, 3, 'searches remain fresh');
  await read({ ...input, cursor: '10' });
  assert.equal(calls, 4);
  scope = 'account-b';
  await read(input);
  assert.equal(calls, 5, 'identity switches do not reuse old candidates');
  now += 30_001;
  await read(input);
  assert.equal(calls, 6, 'expired history is refreshed');
});

test('flat sources offer More chats after a successful page, including an empty page', async () => {
  const pages = await loadReferencePages(sources, '', async ({ sourceId }) => {
    if (sourceId === 'codex') throw Error('harness_cli_missing');
    return { items: [] };
  });
  assert.equal(referenceMenuState(pages, ['archive']).action, 'settings');
  assert.equal(referenceMenuState(pages, []).action, 'more');
  assert.equal(referenceMenuState([pages[1]!], ['archive']).action, undefined);
  const denied = await loadReferencePages(sources, '', async () => {
    throw Error('forbidden');
  });
  assert.deepEqual(referenceMenuState(denied, []).failures, ['forbidden']);
  assert.equal(referenceMenuState(denied, []).action, undefined);
});

test('a failed menu query leaves an independent project library reachable', async () => {
  const source = { id: 'project-search', label: 'Projects', hasProjects: true };
  const read = async () => {
    throw Error('not_found');
  };
  const pages = await loadReferencePages([source], '', read);
  const library = await loadReferenceLibrary([source], '', read, async () => [
    {
      project: { id: 'work', name: 'Work' },
      items: [{ id: 'session', title: 'Available in project' }],
    },
  ]);
  assert.equal(library.sections[0]?.items[0]?.id, 'session');
  assert.equal(referenceMenuState(pages, []).action, 'more');
});
