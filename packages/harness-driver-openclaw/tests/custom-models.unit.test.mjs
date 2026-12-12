import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenClawDriver } from '../dist/index.js';

test('OpenClawDriver forwards reasoning and compat in config.patch when set and omits them when unset', async (t) => {
  const driver = new OpenClawDriver({
    url: 'ws://127.0.0.1:1',
    token: 'test-token',
    timeoutMs: 60000,
    customModels: [
      {
        id: 'deepseek-r',
        provider: 'hh-reasoning',
        protocol: 'chat-completions',
        baseUrl: 'http://127.0.0.1:8000/v1',
        apiKey: 'local-key',
        reasoning: true,
        compat: {
          supportsReasoningEffort: true,
          thinkingFormat: 'deepseek',
        },
      },
      {
        id: 'plain-chat',
        provider: 'hh-plain',
        protocol: 'chat-completions',
        baseUrl: 'http://127.0.0.1:8001/v1',
      },
    ],
  });

  // Replace live gateway client with a deterministic mock so no socket/timer leaks.
  clearTimeout(driver.handshakeTimer);
  driver.client.stop();
  driver.ready = Promise.resolve();
  t.after(async () => {
    await driver.dispose();
  });

  let patchedRaw;
  driver.client = {
    stop() {},
    async stopAndWait() {},
    async request(method, params) {
      if (method === 'config.get') {
        return { hash: 'rev-1', config: {} };
      }
      if (method === 'config.patch') {
        patchedRaw = JSON.parse(params.raw);
        return { ok: true };
      }
      if (method === 'models.list') {
        return {
          models: [
            { id: 'deepseek-r', provider: 'hh-reasoning', name: 'deepseek-r' },
            { id: 'plain-chat', provider: 'hh-plain', name: 'plain-chat' },
          ],
        };
      }
      throw new Error(`Unexpected RPC method: ${method}`);
    },
  };

  await driver.prepareModels();

  assert.ok(patchedRaw, 'config.patch should have been called');
  const reasoningEntry = patchedRaw.models.providers['hh-reasoning'].models[0];
  assert.equal(reasoningEntry.reasoning, true);
  assert.deepEqual(reasoningEntry.compat, {
    supportsReasoningEffort: true,
    thinkingFormat: 'deepseek',
  });

  const plainEntry = patchedRaw.models.providers['hh-plain'].models[0];
  assert.equal('reasoning' in plainEntry, false);
  assert.equal('compat' in plainEntry, false);
});
