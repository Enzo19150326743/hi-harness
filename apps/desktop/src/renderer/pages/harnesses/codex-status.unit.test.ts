import assert from 'node:assert/strict';
import test from 'node:test';
import type { CodexLoginStatus } from '@hi-harness/contracts';

test('remote Codex management recognizes every signed-in CLI status', async (t) => {
  Object.defineProperty(globalThis, 'window', {
    value: { addEventListener() {}, navigator: { language: 'en' } },
    configurable: true,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });
  const { isCodexSignedIn } = await import('./codex-status.js');
  const expected = {
    chatgpt: true,
    localChatgpt: true,
    apiKey: true,
    accessToken: true,
    personalAccessToken: true,
    workloadIdentity: true,
    bedrockApiKey: true,
    bedrockAwsKeys: true,
    signedOut: false,
    unknown: false,
  } satisfies Record<CodexLoginStatus, boolean>;
  for (const status of Object.keys(expected) as CodexLoginStatus[])
    assert.equal(isCodexSignedIn(status), expected[status], status);
  assert.equal(isCodexSignedIn(undefined), false);
});
