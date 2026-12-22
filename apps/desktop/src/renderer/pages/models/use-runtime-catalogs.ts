import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import {
  isInstallableHarnessKind,
  type ChatProfile,
  type HarnessInstallationStatus,
  type RuntimeModel,
} from '@hi-harness/contracts';
import { t } from '../../i18n/locale.js';
import type { ModelCatalog } from './model-catalog.js';
import type { client } from '../../host/chat-client.js';

export const UNCONNECTED_OPENCODE_PROFILE_ID = '__opencode_connect__';
const INSTALLATIONS_STORAGE_PREFIX = 'hh.harnessInstallations:';
const CATALOG_STORAGE_PREFIX = 'hh.runtimeCatalog:';

export type Catalog = ModelCatalog & { loading: boolean };
interface Snapshot {
  profiles?: ChatProfile[];
  directoryLoading?: boolean;
  directoryError?: boolean;
  catalogs: ReadonlyMap<string, Catalog>;
}

let sharedInstallations:
  | { identity: string | null; value: HarnessInstallationStatus; fresh: boolean }
  | undefined;
let inflightInstallations:
  | { identity: string | null; promise: Promise<HarnessInstallationStatus | undefined> }
  | undefined;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('hh-identity-changed', () => {
    sharedInstallations = undefined;
    inflightInstallations = undefined;
  });
}

function readStoredInstallations(identity: string | null): HarnessInstallationStatus | undefined {
  try {
    const raw = localStorage.getItem(INSTALLATIONS_STORAGE_PREFIX + (identity ?? ''));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as HarnessInstallationStatus) : undefined;
  } catch {
    return undefined;
  }
}

export function rememberHarnessInstallations(
  identity: string | null,
  value: HarnessInstallationStatus,
) {
  sharedInstallations = { identity, value, fresh: true };
  try {
    localStorage.setItem(INSTALLATIONS_STORAGE_PREFIX + (identity ?? ''), JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function markHarnessInstallationsStale() {
  if (sharedInstallations) sharedInstallations = { ...sharedInstallations, fresh: false };
}

function catalogStorageKey(identity: string | null, profileId: string) {
  return CATALOG_STORAGE_PREFIX + (identity ?? '') + ':' + profileId;
}

function readStoredCatalog(identity: string | null, profileId: string): RuntimeModel[] | undefined {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function')
      return undefined;
    const raw = localStorage.getItem(catalogStorageKey(identity, profileId));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as RuntimeModel[]) : undefined;
  } catch {
    return undefined;
  }
}

function rememberCatalog(identity: string | null, profileId: string, items: RuntimeModel[]) {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') return;
    localStorage.setItem(catalogStorageKey(identity, profileId), JSON.stringify(items));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function clearHarnessInstallationsCache() {
  sharedInstallations = undefined;
  inflightInstallations = undefined;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.removeItem === 'function') {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(INSTALLATIONS_STORAGE_PREFIX) || key.startsWith(CATALOG_STORAGE_PREFIX))
          localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore mock localStorage without enumeration/removeItem.
  }
}

/**
 * Align the picker rail with Settings -> Runtime "Current / Ready to use":
 * - Hide runtimes whose local CLI is not installed or whose managed desktop connection failed.
 * - Include locally installed OpenCode (compatible version) even before connectHarness('opencode') has run.
 */
export function filterInstalledProfiles(
  profiles: readonly ChatProfile[],
  installations?: HarnessInstallationStatus,
): ChatProfile[] {
  const filtered = profiles.filter((profile) => {
    if (isInstallableHarnessKind(profile.kind)) {
      if (profile.kind === 'codex') {
        if (profile.desktopDefaultConnection) {
          if (installations?.codex === false || profile.connectionFailure) return false;
          if (profile.availability === 'unavailable' && !profile.recovering) return false;
        }
      } else if (installations?.[profile.kind] === false) {
        return false;
      }
    }
    return true;
  });
  if (
    installations?.opencode === true &&
    !installations.unsupportedOpenCode &&
    !filtered.some((profile) => profile.kind === 'opencode')
  ) {
    filtered.push({
      profileId: UNCONNECTED_OPENCODE_PROFILE_ID,
      kind: 'opencode',
      hostId: 'local',
      availability: 'ready',
    });
  }
  return filtered;
}

type CatalogApi = Pick<typeof client, 'profiles' | 'models'> & {
  harnessInstallations?: typeof client.harnessInstallations;
  connectHarness?: typeof client.connectHarness;
};

// One store per (identity, harnessRevision). Subscribers leave the old store before late responses can update the UI.
export function createRuntimeCatalogs(api: CatalogApi, identity: string | null = null) {
  let snapshot: Snapshot = { catalogs: new Map() };
  let catalogEpoch = 0;
  let lastRawProfiles: readonly ChatProfile[] | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    for (const update of listeners) update();
  };
  const put = (catalog: Catalog) =>
    publish({ ...snapshot, catalogs: new Map(snapshot.catalogs).set(catalog.profileId, catalog) });
  let directory: Promise<void> | undefined;
  const pending = new Map<string, Promise<void>>();
  function fetchFreshInstallations(): Promise<HarnessInstallationStatus | undefined> {
    if (!api.harnessInstallations) return Promise.resolve(undefined);
    if (inflightInstallations && inflightInstallations.identity === identity)
      return inflightInstallations.promise;
    const promise = api
      .harnessInstallations()
      .then((value) => {
        rememberHarnessInstallations(identity, value);
        return value;
      })
      .catch(() => undefined)
      .finally(() => {
        if (inflightInstallations?.promise === promise) inflightInstallations = undefined;
      });
    inflightInstallations = { identity, promise };
    return promise;
  }
  function cachedInstallations(): { value: HarnessInstallationStatus; fresh: boolean } | undefined {
    if (sharedInstallations && sharedInstallations.identity === identity)
      return { value: sharedInstallations.value, fresh: sharedInstallations.fresh };
    const stored = readStoredInstallations(identity);
    if (stored) {
      sharedInstallations = { identity, value: stored, fresh: false };
      return { value: stored, fresh: false };
    }
    return undefined;
  }
  function loadSelectableProfiles(retry = false) {
    if (directory) return directory;
    if (snapshot.profiles && !retry) return Promise.resolve();
    const cached = !retry && api.harnessInstallations ? cachedInstallations() : undefined;
    if (cached) {
      // Render immediately using the cached installation status, then revalidate silently if stale.
      directory = api
        .profiles(undefined, 'selection')
        .then(
          (profiles) => {
            lastRawProfiles = profiles;
            publish({
              ...snapshot,
              profiles: filterInstalledProfiles(profiles, cached.value),
              directoryLoading: false,
              directoryError: false,
            });
            if (!cached.fresh) {
              void fetchFreshInstallations().then((fresh) => {
                if (!fresh || !lastRawProfiles) return;
                const next = filterInstalledProfiles(lastRawProfiles, fresh);
                if (
                  next.length !== snapshot.profiles?.length ||
                  next.some((item, i) => item.profileId !== snapshot.profiles?.[i]?.profileId)
                ) {
                  publish({ ...snapshot, profiles: next });
                }
              });
            }
          },
          () => publish({ ...snapshot, directoryLoading: false, directoryError: true }),
        )
        .finally(() => {
          directory = undefined;
        });
      return directory;
    }
    publish({ ...snapshot, directoryLoading: true });
    directory = Promise.all([api.profiles(undefined, 'selection'), fetchFreshInstallations()])
      .then(
        ([profiles, installations]) => {
          lastRawProfiles = profiles;
          publish({
            ...snapshot,
            profiles: filterInstalledProfiles(profiles, installations),
            directoryLoading: false,
            directoryError: false,
          });
        },
        () => publish({ ...snapshot, directoryLoading: false, directoryError: true }),
      )
      .finally(() => {
        directory = undefined;
      });
    return directory;
  }
  function invalidateCatalogs() {
    catalogEpoch += 1;
    pending.clear();
    if (snapshot.catalogs.size) publish({ ...snapshot, catalogs: new Map() });
  }
  function ensureCatalog(profileId: string, retry = false) {
    const request = pending.get(profileId);
    if (request) return request;
    const current = snapshot.catalogs.get(profileId);
    if (current && !retry) return Promise.resolve();
    const stored =
      !current && !retry && profileId !== UNCONNECTED_OPENCODE_PROFILE_ID
        ? readStoredCatalog(identity, profileId)
        : undefined;
    const previous = current?.items ?? stored ?? [];
    const epoch = catalogEpoch;
    const loadModels = async () => {
      let targetId = profileId;
      if (profileId === UNCONNECTED_OPENCODE_PROFILE_ID) {
        if (!api.connectHarness) throw new Error('opencode_connect_unavailable');
        const connected = await api.connectHarness('opencode');
        targetId = connected.profileId;
        const connectedProfiles = await api.profiles('opencode').catch(() => []);
        const resolved = connectedProfiles.find((item) => item.profileId === targetId) ?? {
          profileId: targetId,
          kind: 'opencode' as const,
          hostId: 'local',
          availability: 'ready' as const,
        };
        if (epoch === catalogEpoch && snapshot.profiles) {
          const nextProfiles = snapshot.profiles.map((item) =>
            item.profileId === UNCONNECTED_OPENCODE_PROFILE_ID ? resolved : item,
          );
          publish({ ...snapshot, profiles: nextProfiles });
        }
      }
      const items = await api.models(targetId);
      rememberCatalog(identity, targetId, items);
      if (epoch !== catalogEpoch) return;
      const catalogs = new Map(snapshot.catalogs);
      if (targetId !== profileId) catalogs.delete(profileId);
      catalogs.set(targetId, { profileId: targetId, items, loading: false });
      publish({ ...snapshot, catalogs });
    };
    const result = loadModels()
      .catch(() => {
        if (epoch !== catalogEpoch) return;
        put({
          profileId,
          items: previous,
          loading: false,
          error: t('desktop.chat.modelListUnavailable'),
        });
      })
      .finally(() => {
        if (pending.get(profileId) === result) pending.delete(profileId);
      });
    pending.set(profileId, result);
    // When stale models are cached locally, render them immediately without a spinner while revalidating.
    put({ profileId, items: previous, loading: !stored });
    return result;
  }
  return {
    loadSelectableProfiles,
    ensureCatalog,
    invalidateCatalogs,
    getSnapshot: () => snapshot,
    subscribe(update: () => void) {
      listeners.add(update);
      return () => {
        listeners.delete(update);
      };
    },
  };
}

export function useRuntimeCatalogs(
  api: CatalogApi,
  identity: string | null,
  harnessRevision: number,
  modelSettingsRevision: number,
  catalogRevision: number,
) {
  const previousHarness = useRef({ identity, harnessRevision });
  if (
    previousHarness.current.identity !== identity ||
    previousHarness.current.harnessRevision !== harnessRevision
  ) {
    if (previousHarness.current.harnessRevision !== harnessRevision)
      markHarnessInstallationsStale();
    previousHarness.current = { identity, harnessRevision };
  }
  const store = useMemo(
    () => createRuntimeCatalogs(api, identity),
    [api, identity, harnessRevision],
  );
  const catalogVersion = useRef({ store, modelSettingsRevision, catalogRevision });
  useEffect(() => {
    const prev = catalogVersion.current;
    if (
      prev.store === store &&
      (prev.modelSettingsRevision !== modelSettingsRevision ||
        prev.catalogRevision !== catalogRevision)
    ) {
      store.invalidateCatalogs();
    }
    catalogVersion.current = { store, modelSettingsRevision, catalogRevision };
  }, [store, modelSettingsRevision, catalogRevision]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return {
    ...snapshot,
    ensureCatalog: store.ensureCatalog,
    loadSelectableProfiles: store.loadSelectableProfiles,
  };
}
