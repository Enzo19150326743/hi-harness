import { useMemo, useSyncExternalStore } from 'react';
import type { RuntimeKind } from '@hi-harness/contracts';

export interface FavoriteModelEntry {
  profileId: string;
  modelKey: string;
  name: string;
  kind: RuntimeKind;
  addedAt: number;
}
type Key = Pick<FavoriteModelEntry, 'profileId' | 'modelKey'>;
const storageKey = (identity: string | null) =>
  'hh.desktop.model-favorites.v1:' + (identity ?? 'default');
const same = (a: Key, b: Key) => a.profileId === b.profileId && a.modelKey === b.modelKey;
export const isFavorite = (entries: FavoriteModelEntry[], key: Key) =>
  entries.some((entry) => same(entry, key));
export function toggleFavorite(entries: FavoriteModelEntry[], entry: FavoriteModelEntry) {
  return isFavorite(entries, entry)
    ? entries.filter((item) => !same(item, entry))
    : [entry, ...entries];
}
export function readFavorites(raw: string | null): FavoriteModelEntry[] {
  if (!raw) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    const seen = new Set<string>();
    return entries.filter((entry) => {
      if (
        !entry ||
        typeof entry.addedAt !== 'number' ||
        ![entry.profileId, entry.modelKey, entry.name, entry.kind].every(
          (value) => typeof value === 'string',
        )
      )
        return false;
      const key = JSON.stringify([entry.profileId, entry.modelKey]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch {
    return [];
  }
}
const eventName = 'hh-model-favorites-changed';
function subscribe(update: () => void) {
  window.addEventListener(eventName, update);
  window.addEventListener('storage', update);
  return () => {
    window.removeEventListener(eventName, update);
    window.removeEventListener('storage', update);
  };
}
export function useModelFavorites(identity: string | null) {
  const key = storageKey(identity);
  const read = () => {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const entries = useMemo(() => readFavorites(raw), [raw]);
  return {
    entries,
    toggle(entry: FavoriteModelEntry) {
      const next = toggleFavorite(readFavorites(read()), entry);
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch (error) {
        console.warn('Could not save model favorites', error);
        return;
      }
      window.dispatchEvent(new Event(eventName));
    },
  };
}
