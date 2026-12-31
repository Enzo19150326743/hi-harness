import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';

const mockAcp = fileURLToPath(
  new URL('../../packages/harness-driver-qwen-code/tests/fixtures/mock-acp.mjs', import.meta.url),
);

const provider = (id, name) => ({
  id,
  name,
  modelId: `qwen-route:v1:${id.toLowerCase()}`,
  authType: 'openai',
  baseModelId: 'shared-model',
  channelBaseUrlDigest: `sha256:${id.toLowerCase()}`,
  envKey: `KEY_${id}`,
});

async function startService(t, root, configPath) {
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({
      profiles: [
        {
          profileId: 'qwen-code',
          kind: 'qwen-code',
          cwd: root,
          command: process.execPath,
          commandArgs: [mockAcp, '--acp', '--provider-config', configPath],
        },
      ],
    }),
  );
  const token = 'qwen-provider-e2e-token-for-gateway';
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      storage: { dataRoot: root },
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      accounts: [{ tenantId: 'test', accountId: 'owner', token }],
    },
  );
  const start = () => startRuntimeService(config);
  let service = await start();
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(service.url + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (response.status !== 200)
      throw Object.assign(new Error(JSON.stringify(value)), { status: response.status, value });
    return value;
  };
  return {
    client: createChatClient({ request }),
    async restart() {
      await service.stop();
      service = await start();
    },
  };
}

test('Qwen Code restores the original provider and requires an explicit choice when it disappears', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-qwen-provider-'));
  const configPath = join(root, 'providers.json');
  const both = [provider('A', 'Shared A'), provider('B', 'Shared B')];
  await writeFile(configPath, JSON.stringify({ active: 'A', providers: both }));
  const env = await startService(t, root, configPath);
  const { client } = env;
  const profileId = 'qwen-code';
  const tracePath = configPath + '.trace';
  const trace = async (marker) => {
    try {
      return (await readFile(tracePath, 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .filter((entry) => entry.marker === marker);
    } catch {
      return [];
    }
  };
  const { conversationId, model } = await client.main(profileId);
  assert.equal(model?.id, 'qwen-route:v1:a');
  assert.ok(model?.provider);
  const providerA = model.provider;

  await client.send(conversationId, 'FIRST', 'turn-1');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(conversationId);
      assert.equal(snapshot.status, 'succeeded');
      assert.ok(snapshot.runs.length >= 2);
      const entries = await trace('FIRST');
      assert.ok(entries.length > 0);
      assert.ok(entries.every((entry) => entry.provider === 'A'));
    },
    { timeout: 12_000, interval: 60 },
  );
  const nativeSessionId = (await client.get(conversationId)).nativeSessionId;

  // The CLI switches its active provider externally; provider A is still configured.
  await writeFile(configPath, JSON.stringify({ active: 'B', providers: both }));
  await env.restart();
  await client.send(conversationId, 'SECOND', 'turn-2');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(conversationId);
      assert.equal(snapshot.status, 'succeeded');
      assert.ok(snapshot.runs.length >= 4);
      const entries = await trace('SECOND');
      assert.ok(entries.length > 0);
      assert.ok(entries.every((entry) => entry.provider === 'A'));
      assert.equal(snapshot.nativeSessionId, nativeSessionId);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Provider A disappears; provider B remains with a different route and connection identity.
  await writeFile(
    configPath,
    JSON.stringify({ active: 'B', providers: [provider('B', 'Shared B')] }),
  );
  await env.restart();
  const restored = await client.get(conversationId);
  assert.equal(restored.model?.provider, providerA);
  const catalog = await client.models(profileId);
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0]?.id, 'qwen-route:v1:b');
  assert.notEqual(catalog[0]?.provider, providerA);

  // The stored selection no longer matches the loaded catalog, so the UI requires an explicit choice.
  assert.equal(
    catalog.some(
      (model) => model.id === restored.model?.id && model.provider === restored.model?.provider,
    ),
    false,
  );

  const selected = await client.selectRuntime(conversationId, {
    profileId,
    model: { id: catalog[0].id, provider: catalog[0].provider },
  });
  assert.equal(selected.model?.provider, catalog[0].provider);
  await client.send(conversationId, 'THIRD', 'turn-3');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(conversationId);
      assert.equal(snapshot.status, 'succeeded');
      assert.ok(snapshot.runs.length >= 6);
      const entries = await trace('THIRD');
      assert.ok(entries.length > 0);
      assert.ok(entries.every((entry) => entry.provider === 'B'));
    },
    { timeout: 12_000, interval: 60 },
  );
});
