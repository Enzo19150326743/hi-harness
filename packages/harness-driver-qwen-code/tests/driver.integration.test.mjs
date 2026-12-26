import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHarness } from '@hi-harness/harness-adapter';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createScriptedHarness(overrides = {}) {
  return createHarness('qwen-code', {
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, '--acp'],
    ...overrides,
  });
}

test('Qwen Code driver discovers models, runs turns with model and permission selection, and handles approvals & cancellation', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const info = await harness.describe();
  assert.equal(info.name, 'qwen-code');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '0.30.9');

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'qwen3.8-max');
  assert.equal(models[0]?.isDefault, true);

  const session = await harness.createConversation({
    model: { id: 'qwen3.8-plus' },
    permission: 'auto',
    systemPrompt: 'SYS_SESSION',
  });

  const handle = harness.startRun(session.id, 'HELLO');
  const events = [];
  for await (const event of handle.events()) events.push(event);
  const res = await handle.result;
  assert.equal(res.status, 'completed');
  assert.match(res.text, /model=qwen3\.8-plus/);
  assert.match(res.text, /mode=auto-edit/);
  assert.match(res.text, /sys=yes/);
  assert.ok(events.some((e) => e.type === 'usage.updated' && e.usage.totalTokens === 15));

  const permHandle = harness.startRun(session.id, 'NEED_PERMISSION');
  const permEvents = [];
  for await (const event of permHandle.events()) {
    permEvents.push(event);
    if (event.type === 'approval.requested') {
      await harness.respondApproval(permHandle.id, event.request.id, 'allow');
    }
  }
  const permRes = await permHandle.result;
  assert.equal(permRes.status, 'completed');
  assert.equal(permRes.text, 'APPROVED');
  assert.ok(permEvents.some((e) => e.type === 'approval.requested'));

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await cancelHandle.accepted;
  await harness.interrupt(cancelHandle.id);
  const cancelRes = await cancelHandle.result;
  assert.equal(cancelRes.status, 'cancelled');

  await harness.closeSession(session.id);
});

test('Qwen Code driver falls back to session config options for model selection', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_NO_SET_MODEL: '1', MOCK_ACP_MODEL_CONFIG: 'supported' },
  });
  t.after(() => harness.dispose());

  const session = await harness.createConversation({
    model: { id: 'qwen3.8-plus' },
    permission: 'full',
  });
  const res = await harness.run(session.id, 'HI');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /model=qwen3\.8-plus/);
  assert.match(res.text, /mode=yolo/);
  await harness.closeSession(session.id);
});

test('Qwen Code driver returns an empty model list when authentication is missing', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_AUTH_ERROR: '1' },
  });
  t.after(() => harness.dispose());
  assert.deepEqual(await harness.listModels(), []);
});

test('qwen-code driver resumes a native session after a fresh driver instance', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());
  const session = await harness.createConversation({
    permission: 'ask',
    systemPrompt: 'SYS_SESSION',
  });
  assert.equal((await harness.run(session.id, 'FIRST')).status, 'completed');
  await harness.closeSession(session.id);

  const harness2 = createScriptedHarness();
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, {
    permission: 'ask',
    systemPrompt: 'SYS_SESSION',
  });
  const res = await harness2.run(resumed.id, 'AFTER_RESUME');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /echo=AFTER_RESUME/);
  await harness2.closeSession(resumed.id);
});

const provider = (id, name, modelId = `qwen-route:v1:${id.toLowerCase()}`) => ({
  id,
  name,
  modelId,
  authType: 'openai',
  baseModelId: 'shared-model',
  channelBaseUrlDigest: `sha256:${id.toLowerCase()}`,
  envKey: `KEY_${id}`,
});

async function providerConfigFile(t, config) {
  const dir = await mkdtemp(join(tmpdir(), 'qwen-provider-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'providers.json');
  await writeFile(path, JSON.stringify(config));
  return path;
}

test('Qwen Code restores the original provider connection after the active provider changes externally', async (t) => {
  const configPath = await providerConfigFile(t, {
    active: 'A',
    providers: [provider('A', 'Shared A'), provider('B', 'Shared B')],
  });
  const env = { ...process.env, MOCK_ACP_PROVIDER_CONFIG: configPath };
  const harness = createScriptedHarness({ env });
  t.after(() => harness.dispose());
  const models = await harness.listModels();
  assert.equal(models.length, 2);
  const original = models.find((model) => model.name === 'Shared A');
  assert.ok(original?.provider);
  assert.notEqual(original.provider, models.find((model) => model.name === 'Shared B')?.provider);
  const session = await harness.createConversation({
    model: { id: original.id, provider: original.provider },
    permission: 'ask',
  });
  const first = await harness.run(session.id, 'FIRST');
  assert.equal(first.status, 'completed');
  assert.match(first.text, /provider=A /);
  await harness.closeSession(session.id);

  await writeFile(
    configPath,
    JSON.stringify({
      active: 'B',
      providers: [provider('A', 'Shared A'), provider('B', 'Shared B')],
    }),
  );
  const harness2 = createScriptedHarness({ env });
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, {
    model: { id: original.id, provider: original.provider },
    permission: 'ask',
  });
  const second = await harness2.run(resumed.id, 'AFTER');
  assert.equal(second.status, 'completed');
  assert.match(second.text, /provider=A /);
  assert.match(second.text, /echo=AFTER/);
  await harness2.closeSession(resumed.id);
});

test('Qwen Code refuses a resume when the original provider is gone but another connection exposes the same model ID', async (t) => {
  const modelId = 'shared-model(openai)';
  const configPath = await providerConfigFile(t, {
    active: 'A',
    providers: [provider('A', 'Shared A', modelId)],
  });
  const env = { ...process.env, MOCK_ACP_PROVIDER_CONFIG: configPath };
  const harness = createScriptedHarness({ env });
  t.after(() => harness.dispose());
  const [original] = await harness.listModels();
  assert.equal(original?.id, modelId);
  assert.ok(original?.provider);
  const session = await harness.createConversation({
    model: { id: original.id, provider: original.provider },
    permission: 'ask',
  });
  assert.equal((await harness.run(session.id, 'FIRST')).status, 'completed');
  await harness.closeSession(session.id);

  await writeFile(
    configPath,
    JSON.stringify({ active: 'B', providers: [provider('B', 'Shared B', modelId)] }),
  );
  const harness2 = createScriptedHarness({ env });
  t.after(() => harness2.dispose());
  await assert.rejects(
    () =>
      harness2.resumeSession(session, {
        model: { id: original.id, provider: original.provider },
        permission: 'ask',
      }),
    /model_provider_unavailable/,
  );
});

test('Qwen Code resumes a saved legacy model ID against a route-ID catalog and keeps the original provider', async (t) => {
  const configPath = await providerConfigFile(t, {
    active: 'A',
    providers: [provider('A', 'Shared A'), provider('B', 'Shared B')],
  });
  const env = { ...process.env, MOCK_ACP_PROVIDER_CONFIG: configPath };
  const harness = createScriptedHarness({ env });
  t.after(() => harness.dispose());
  const modelA = (await harness.listModels()).find((model) => model.name === 'Shared A');
  assert.equal(modelA?.id, 'qwen-route:v1:a');
  assert.ok(modelA?.provider);
  const legacySelection = { id: 'shared-model(openai)', provider: modelA.provider };
  const session = await harness.createConversation({
    model: legacySelection,
    permission: 'ask',
  });
  const first = await harness.run(session.id, 'FIRST');
  assert.equal(first.status, 'completed');
  assert.match(first.text, /provider=A /);
  assert.match(first.text, /model=qwen-route:v1:a /);
  await harness.closeSession(session.id);

  await writeFile(
    configPath,
    JSON.stringify({
      active: 'B',
      providers: [provider('A', 'Shared A'), provider('B', 'Shared B')],
    }),
  );
  const harness2 = createScriptedHarness({ env });
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, {
    model: legacySelection,
    permission: 'ask',
  });
  const second = await harness2.run(resumed.id, 'SECOND');
  assert.equal(second.status, 'completed');
  assert.match(second.text, /provider=A /);
  assert.match(second.text, /model=qwen-route:v1:a /);
  assert.match(second.text, /echo=SECOND/);
  await harness2.closeSession(resumed.id);
});
