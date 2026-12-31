import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatProfile, RuntimeModel } from '@hi-harness/contracts';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import {
  clearHarnessInstallationsCache,
  createRuntimeCatalogs,
  filterInstalledProfiles,
  markHarnessInstallationsStale,
  rememberHarnessInstallations,
  UNCONNECTED_OPENCODE_PROFILE_ID,
  useRuntimeCatalogs,
} from './use-runtime-catalogs.js';

test('directory is lazy and uses selection view, catalogs deduplicate, cache and retry independently', async () => {
  const calls: string[] = [];
  const store = createRuntimeCatalogs({
    async profiles(kind, view, id) {
      assert.equal(kind, undefined);
      assert.equal(id, undefined);
      calls.push(String(view));
      return [];
    },
    async models(id) {
      calls.push(id);
      if (id === 'pi' && calls.filter((value) => value === id).length === 1) throw Error('offline');
      return [];
    },
  });
  assert.deepEqual(calls, []);
  await Promise.all([store.loadSelectableProfiles(), store.loadSelectableProfiles()]);
  await store.loadSelectableProfiles();
  assert.deepEqual(calls, ['selection']);
  const pending = store.ensureCatalog('codex');
  assert.equal(store.getSnapshot().catalogs.get('codex')?.loading, true);
  assert.equal(pending, store.ensureCatalog('codex'));
  await pending;
  await store.ensureCatalog('codex');
  await store.ensureCatalog('pi');
  assert.ok(store.getSnapshot().catalogs.get('pi')?.error);
  await store.ensureCatalog('pi', true);
  assert.equal(store.getSnapshot().catalogs.get('pi')?.error, undefined);
  assert.deepEqual(calls, ['selection', 'codex', 'pi', 'pi']);
});

test('identity and revisions reset directory and catalogs, ignoring a late response', async (t) => {
  const { window, document } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.body);
  t.after(async () => {
    await act(async () => root.unmount());
  });
  let finish!: (items: RuntimeModel[]) => void;
  const old = new Promise<RuntimeModel[]>((resolve) => {
    finish = resolve;
  });
  let reads = 0;
  const api = {
    profiles: async () => [],
    models: async (): Promise<RuntimeModel[]> =>
      ++reads === 1 ? old : [{ id: 'new', name: 'new', source: 'native' }],
  };
  let store!: ReturnType<typeof useRuntimeCatalogs>;
  function Probe({ id, harness, settings }: { id: string; harness: number; settings: number }) {
    store = useRuntimeCatalogs(api, id, harness, settings, 0);
    return null;
  }
  const render = (id: string, harness: number, settings: number) =>
    act(async () => root.render(createElement(Probe, { id, harness, settings })));
  await render('alice', 1, 1);
  assert.equal(reads, 0);
  let pending!: Promise<void>;
  await act(async () => {
    pending = store.ensureCatalog('pi');
    await store.loadSelectableProfiles();
  });
  for (const [id, harness, settings] of [
    ['bob', 1, 1],
    ['bob', 2, 1],
    ['bob', 2, 2],
  ] as const) {
    await render(id, harness, settings);
    assert.equal(store.catalogs.size, 0);
    // Model settings revision invalidates model catalogs while keeping the runtime directory warm.
    assert.equal(store.profiles === undefined, settings === 1);
    await act(async () => {
      await Promise.all([store.ensureCatalog('pi'), store.loadSelectableProfiles()]);
    });
  }
  finish([]);
  await pending;
  assert.equal(reads, 4);
  assert.equal(store.catalogs.get('pi')?.items[0]?.id, 'new');
});

test('filterInstalledProfiles and loadSelectableProfiles align with installed runtimes including connectable OpenCode', async () => {
  clearHarnessInstallationsCache();
  const all: ChatProfile[] = [
    {
      profileId: 'codex',
      kind: 'codex',
      hostId: 'local',
      availability: 'ready',
      desktopDefaultConnection: true,
    },
    { profileId: 'pi', kind: 'pi', hostId: 'local', availability: 'ready' },
    {
      profileId: 'openclaw',
      kind: 'openclaw',
      hostId: 'local',
      availability: 'ready',
    },
    {
      profileId: 'antigravity',
      kind: 'antigravity',
      hostId: 'local',
      availability: 'ready',
    },
    {
      profileId: 'gemini',
      kind: 'gemini',
      hostId: 'local',
      availability: 'ready',
    },
  ];
  assert.deepEqual(
    filterInstalledProfiles(all, {
      codex: true,
      pi: false,
      openclaw: false,
      opencode: true,
      antigravity: true,
      gemini: false,
    }).map((p) => p.profileId),
    ['codex', 'antigravity', UNCONNECTED_OPENCODE_PROFILE_ID],
  );
  // Incompatible OpenCode must not be synthesized.
  assert.deepEqual(
    filterInstalledProfiles(all, {
      codex: true,
      pi: false,
      openclaw: false,
      opencode: true,
      unsupportedOpenCode: { version: '0.1.0', managedVersion: '1.19.5' },
      antigravity: false,
      gemini: false,
    }).map((p) => p.profileId),
    ['codex'],
  );
  assert.deepEqual(
    filterInstalledProfiles(
      [{ ...all[0]!, availability: 'unavailable', connectionFailure: 'startup_failed' }, all[1]!],
      { codex: true, pi: true },
    ).map((p) => p.profileId),
    ['pi'],
  );
  // Kimi aligns with installed runtimes: hidden when explicitly uninstalled, selectable when installed or unspecified.
  const kimiOnly: ChatProfile[] = [
    { profileId: 'kimi', kind: 'kimi', hostId: 'local', availability: 'ready' },
  ];
  assert.deepEqual(
    filterInstalledProfiles(kimiOnly, { codex: false, pi: false }).map((p) => p.profileId),
    ['kimi'],
  );
  assert.deepEqual(
    filterInstalledProfiles(kimiOnly, { kimi: false }).map((p) => p.profileId),
    [],
  );
  const calls: string[] = [];
  const store = createRuntimeCatalogs(
    {
      profiles: async (kind) =>
        kind === 'opencode'
          ? [
              {
                profileId: 'opencode-local-acp',
                kind: 'opencode',
                hostId: 'local',
                availability: 'ready',
              },
            ]
          : all,
      models: async (id) => {
        calls.push('models:' + id);
        return [{ id: 'zen', name: 'OpenCode Zen', source: 'native' }];
      },
      connectHarness: async (kind) => {
        calls.push('connect:' + kind);
        return { profileId: 'opencode-local-acp' };
      },
      harnessInstallations: async () => {
        calls.push('installations');
        return {
          canManage: true,
          codex: true,
          pi: false,
          openclaw: false,
          opencode: true,
          antigravity: true,
          gemini: false,
        };
      },
    },
    'alice',
  );
  await store.loadSelectableProfiles();
  assert.deepEqual(
    store.getSnapshot().profiles?.map((p) => p.profileId),
    ['codex', 'antigravity', UNCONNECTED_OPENCODE_PROFILE_ID],
  );
  // Clicking the synthesized OpenCode tab lazily connects OpenCode and replaces the placeholder with its real profileId.
  await store.ensureCatalog(UNCONNECTED_OPENCODE_PROFILE_ID);
  assert.deepEqual(calls, ['installations', 'connect:opencode', 'models:opencode-local-acp']);
  assert.deepEqual(
    store.getSnapshot().profiles?.map((p) => p.profileId),
    ['codex', 'antigravity', 'opencode-local-acp'],
  );
  assert.equal(store.getSnapshot().catalogs.get('opencode-local-acp')?.items[0]?.id, 'zen');

  // Shared installations cache avoids re-probing when Settings already read installations.
  rememberHarnessInstallations('bob', {
    codex: true,
    pi: false,
    openclaw: false,
    antigravity: true,
    gemini: false,
    opencode: false,
  });
  let probed = 0;
  const cached = createRuntimeCatalogs(
    {
      profiles: async () => all,
      models: async () => [],
      harnessInstallations: async () => {
        probed += 1;
        return { canManage: true, codex: true, pi: false, openclaw: false, opencode: false };
      },
    },
    'bob',
  );
  await cached.loadSelectableProfiles();
  assert.equal(probed, 0);
  assert.deepEqual(
    cached.getSnapshot().profiles?.map((p) => p.profileId),
    ['codex', 'antigravity'],
  );

  // Stale installations render immediately without blocking on a slow probe, then update silently.
  markHarnessInstallationsStale();
  let finishRefresh!: (status: {
    canManage: boolean;
    codex: boolean;
    pi: boolean;
    openclaw: boolean;
    opencode: boolean;
    antigravity: boolean;
    gemini: boolean;
  }) => void;
  const staleStore = createRuntimeCatalogs(
    {
      profiles: async () => all,
      models: async () => [],
      harnessInstallations: () =>
        new Promise((resolve) => {
          finishRefresh = resolve;
        }),
    },
    'bob',
  );
  await staleStore.loadSelectableProfiles();
  assert.equal(staleStore.getSnapshot().directoryLoading, false);
  assert.deepEqual(
    staleStore.getSnapshot().profiles?.map((p) => p.profileId),
    ['codex', 'antigravity'],
  );
  finishRefresh({
    canManage: true,
    codex: true,
    pi: false,
    openclaw: false,
    opencode: true,
    antigravity: true,
    gemini: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(
    staleStore.getSnapshot().profiles?.map((p) => p.profileId),
    ['codex', 'antigravity', UNCONNECTED_OPENCODE_PROFILE_ID],
  );
  clearHarnessInstallationsCache();
});

test('catalogs render immediately from localStorage cache without loading spinner while revalidating', async () => {
  const storage = new Map<string, string>();
  const previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
  try {
    const first = createRuntimeCatalogs(
      {
        profiles: async () => [],
        models: async () => [{ id: 'cached-model', name: 'Cached Model', source: 'native' }],
      },
      'alice',
    );
    await first.ensureCatalog('codex');

    let finishRefresh!: (items: RuntimeModel[]) => void;
    const second = createRuntimeCatalogs(
      {
        profiles: async () => [],
        models: () =>
          new Promise<RuntimeModel[]>((resolve) => {
            finishRefresh = resolve;
          }),
      },
      'alice',
    );
    const pending = second.ensureCatalog('codex');
    // Immediately shows cached models with loading: false before network finishes.
    assert.equal(second.getSnapshot().catalogs.get('codex')?.loading, false);
    assert.equal(second.getSnapshot().catalogs.get('codex')?.items[0]?.id, 'cached-model');

    finishRefresh([{ id: 'fresh-model', name: 'Fresh Model', source: 'native' }]);
    await pending;
    assert.equal(second.getSnapshot().catalogs.get('codex')?.items[0]?.id, 'fresh-model');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: previousStorage,
    });
  }
});
