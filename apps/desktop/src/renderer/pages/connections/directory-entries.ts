import type { ChannelApplication, ChannelConnectionView } from '@hi-harness/contracts';
import { isMessageKey, type MessageKey } from '../../i18n/locale-messages.js';

type AppIdentity = Pick<ChannelConnectionView, 'pluginId' | 'applicationId'>;
export function appKey(app: AppIdentity) {
  return JSON.stringify([app.pluginId, app.applicationId ?? app.pluginId]);
}

export function applicationOf(item: ChannelConnectionView): ChannelApplication {
  return {
    pluginId: item.pluginId,
    applicationId: item.applicationId ?? item.pluginId,
    presentation: item.presentation,
  };
}

export function mergeApplications(...sources: (readonly ChannelApplication[])[]) {
  const entries = new Map<string, ChannelApplication>();
  for (const apps of sources)
    for (const app of apps) {
      const key = appKey(app);
      if (!entries.has(key)) entries.set(key, app);
    }
  return Array.from(entries.values());
}

export function shortCaption(app: ChannelApplication): MessageKey | undefined {
  if (app.presentation.deviceCapability === 'system-notifications')
    return 'connections.directory.notifications';
  const key = `connections.directory.app.${app.applicationId}`;
  return app.pluginId === 'composio' && isMessageKey(key) ? key : undefined;
}

export function categoryMessage(name: string): MessageKey | undefined {
  const key = `connections.directory.category.${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
  return isMessageKey(key) ? key : undefined;
}

// Use the unfiltered first page so a search or category change never reorders the shortcuts.
export function categoryShortcuts(
  categories: readonly string[],
  applications: readonly ChannelApplication[],
) {
  const names = new Map(categories.map((name) => [name.toLowerCase(), name]));
  const shortcuts = new Set<string>();
  for (const app of applications) {
    for (const category of app.presentation.categories ?? []) {
      const name = names.get(category.toLowerCase());
      if (name && categoryMessage(name)) shortcuts.add(name);
      if (shortcuts.size === 3) return [...shortcuts];
    }
  }
  for (const name of names.values()) {
    shortcuts.add(name);
    if (shortcuts.size === 3) break;
  }
  return [...shortcuts];
}

// macOS starts the collector by default. Only a selected source makes it a user connection.
export function macNotificationEntry(selectedApplications: number | undefined, ready: boolean) {
  if (!selectedApplications) return 'unconfigured';
  return ready ? 'connected' : 'attention';
}

// Keep simultaneous connections distinct and resume the in-flight account first.
export function preferredAccounts(
  items: readonly ChannelConnectionView[],
  pending: readonly string[],
  matches: readonly ChannelConnectionView[] = [],
) {
  const result = new Map<string, ChannelConnectionView>();
  const score = (row: ChannelConnectionView) =>
    pending.includes(row.connectionId)
      ? 4
      : row.state === 'connected'
        ? 3
        : row.state === 'reauthorization_required'
          ? 2
          : row.state === 'connecting' || row.lastError
            ? 1
            : 0;
  // An exact account search takes precedence over a healthier, unrelated account.
  const matchingApps = new Set(matches.map(appKey));
  for (const item of [...matches, ...items.filter((row) => !matchingApps.has(appKey(row)))]) {
    const key = appKey(item);
    const previous = result.get(key);
    if (!previous || score(item) > score(previous)) result.set(key, item);
  }
  return result;
}
