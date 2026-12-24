import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChannelApplication, ChannelConnectionView } from '@hi-harness/contracts';
import {
  applicationOf,
  appKey,
  categoryShortcuts,
  macNotificationEntry,
  mergeApplications,
  preferredAccounts,
  shortCaption,
} from './directory-entries.js';

function app(applicationId: string, pluginId = 'composio'): ChannelApplication {
  return {
    pluginId,
    applicationId,
    presentation: {
      name: applicationId,
      description: '',
      summary: '',
      logo: '',
      sources: [],
      abilities: [],
      permissions: [],
      categories: ['Email'],
    },
  };
}

test('directory uses only registered apps and deduplicates pages within each provider', () => {
  const other = app('gmail', 'other');
  const gmail = app('gmail');
  const github = app('github');
  const drive = app('googledrive');
  const extra = { ...app('new'), popular: true };
  const linear = app('linear');
  const apps = mergeApplications([other, linear, drive, github], [gmail, app('github'), extra]);
  assert.deepEqual(apps, [other, linear, drive, github, gmail, extra]);
  assert.equal(shortCaption(extra), undefined);
  assert.equal(shortCaption(other), undefined);
  assert.equal(shortCaption(gmail), 'connections.directory.app.gmail');
  const notifications = app('notifications', 'device');
  notifications.presentation.deviceCapability = 'system-notifications';
  assert.equal(shortCaption(notifications), 'connections.directory.notifications');
});

test('category shortcuts follow the catalog first page and preserve service filter values', () => {
  const categories = ['Notes', 'Email', 'Other', 'Developer Tools', 'AI agents'];
  const top = app('one');
  const next = app('two');
  top.presentation.categories = ['missing', 'Other', 'email', 'Email'];
  next.presentation.categories = ['developer tools', 'AI agents', 'Notes'];
  assert.deepEqual(categoryShortcuts(categories, [top, next]), [
    'Email',
    'Developer Tools',
    'AI agents',
  ]);
  assert.deepEqual(categoryShortcuts(categories, [next, top]), [
    'Developer Tools',
    'AI agents',
    'Notes',
  ]);
  assert.deepEqual(categoryShortcuts(['New', 'Notes'], [top]), ['New', 'Notes']);
  assert.deepEqual(categoryShortcuts([], [top]), []);
});

test('account matches override default ranking only for the matching app', () => {
  const active: ChannelConnectionView = {
    ...app('github'),
    connectionId: 'first',
    state: 'connected',
  };
  const expired: ChannelConnectionView = {
    ...active,
    connectionId: 'second',
    state: 'reauthorization_required',
  };
  const legacy: ChannelConnectionView = {
    pluginId: 'mail',
    presentation: app('mail').presentation,
    connectionId: 'third',
    state: 'connected',
  };
  const items = [expired, active, legacy];
  const key = appKey(active);
  assert.equal(preferredAccounts(items, []).get(key), active);
  assert.equal(preferredAccounts(items, ['second']).get(key), expired);
  const search = preferredAccounts(items, [], [expired]);
  assert.equal(search.get(key), expired);
  assert.equal(search.get(appKey(applicationOf(legacy))), legacy);
});

test('macOS notification membership follows selected sources even when the collector starts automatically', () => {
  assert.equal(macNotificationEntry(undefined, false), 'unconfigured');
  assert.equal(macNotificationEntry(0, false), 'unconfigured');
  assert.equal(macNotificationEntry(0, true), 'unconfigured');
  assert.equal(macNotificationEntry(2, false), 'attention');
  assert.equal(macNotificationEntry(1, true), 'connected');
});
