import assert from 'node:assert/strict';
import test from 'node:test';
import type { AccountSessionView } from '@hi-harness/contracts';
import { runtimeDisplayOrder, runtimeSearch } from '../harnesses/runtime-labels.js';
import {
  codexSetupState,
  onboardingApplications,
  onboardingKey,
  readOnboarding,
} from './onboarding-state.js';

test('setup offers Windows notifications before the first connection only when both host and catalog support it', () => {
  const windows = { pluginId: 'windows-notifications' };
  const feishu = { pluginId: 'feishu' };
  const dingtalk = { pluginId: 'dingtalk' };
  const catalog = [feishu, { pluginId: 'another-channel' }, windows, dingtalk];
  assert.deepEqual(onboardingApplications(catalog, windows.pluginId), [windows, feishu, dingtalk]);
  assert.deepEqual(onboardingApplications(catalog), [feishu, dingtalk]);
  assert.deepEqual(onboardingApplications([feishu], windows.pluginId), [feishu]);
});

test('runtime search matches aliases by prefix and searches each name, profile and model separately', () => {
  const results = (query: string) =>
    runtimeDisplayOrder.filter((kind) => runtimeSearch(query).matches(kind));
  assert.deepEqual(results('Pi'), ['pi']);
  assert.deepEqual(results('anth'), ['claude-code']);
  for (const query of ['WorkBuddy', 'CodeBuddy', 'Tencent', '腾讯'])
    assert.deepEqual(results(query), ['workbuddy']);
  assert.deepEqual(results('chat'), ['codex']);
  assert.deepEqual(results('ude_code'), ['claude-code']);
  const fields = ['local', 'GPT-5'];
  assert.equal(runtimeSearch('gpt5').matches('codex', fields), true);
  assert.equal(runtimeSearch('localgpt').matches('codex', fields), false);
});

const session = (accountId: string, agentId: string, tenantId = 'local') =>
  ({ account: { accountId, tenantId }, agent: { agentId } }) as AccountSessionView;
test('onboarding progress is isolated by tenant, account and PA; existing users are not enrolled', () => {
  const values = new Map<string, string>();
  const store = { getItem: (key: string) => values.get(key) ?? null };
  const key = onboardingKey(session('alice', 'first'));
  assert.equal(readOnboarding(store, key), undefined);
  values.set(key, 'agent');
  assert.equal(readOnboarding(store, key), 'agent');
  for (const other of [
    session('bob', 'first'),
    session('alice', 'second'),
    session('alice', 'first', 'other'),
  ])
    assert.equal(readOnboarding(store, onboardingKey(other)), undefined);
  values.set(key, 'guide');
  assert.equal(readOnboarding(store, key), 'guide');
  values.set(key, 'dismissed');
  assert.equal(readOnboarding(store, key), 'dismissed');
});
test('invalid stored UI state is not interpreted as completion or new authorization', () => {
  for (const value of ['', 'connected', '{"goal":true}', 'approved', 'null'])
    assert.equal(readOnboarding({ getItem: () => value }, 'key'), undefined);
});

test('a custom Codex CLI without version metadata can sign in and become selectable', () => {
  const status = {
    cliAvailability: 'available',
    currentVersion: null,
    requiresLocalLogin: true,
  } as const;
  assert.equal(codexSetupState({ ...status, loginStatus: 'signedOut' }).state, 'login');
  assert.equal(codexSetupState({ ...status, loginStatus: 'chatgpt' }).state, 'ready');
});
