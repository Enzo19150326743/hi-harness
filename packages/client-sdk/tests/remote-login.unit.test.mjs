import assert from 'node:assert/strict';
import test from 'node:test';
import { createChatClient } from '../dist/index.js';

test('remote sign-in and Responses probes keep answers and keys in POST bodies', async () => {
  const requests = [];
  const client = createChatClient({
    async request(path, method, body) {
      requests.push([path, method, body]);
    },
  });
  const answer = { action: 'complete', flowId: 'fixture', answer: 'fixture-code' };
  const probe = { baseUrl: 'https://api.example.com/v1', model: 'demo', apiKey: 'fixture' };
  await client.harnessSetupStatus('antigravity');
  await client.antigravityLogin(answer);
  await client.codexOAuth(answer);
  await client.codexInstallation(true, 'B');
  await client.codexOAuth(answer, 'B');
  await client.testResponses(probe);
  assert.deepEqual(requests, [
    ['/v1/harness-installations/antigravity/setup', 'GET', undefined],
    ['/v1/harness-installations/antigravity/configure', 'POST', answer],
    ['/v1/harness-installations/codex/oauth', 'POST', answer],
    ['/v1/harness-installations/codex?view=selected&profileId=B', 'GET', undefined],
    ['/v1/harness-installations/codex/oauth?profileId=B', 'POST', answer],
    ['/v1/model-providers/test', 'POST', probe],
  ]);
});
