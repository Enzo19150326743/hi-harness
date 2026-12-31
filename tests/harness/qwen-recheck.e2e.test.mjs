import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';

async function startService(t, root, modelsFile) {
  const script = join(root, 'mock-qwen.mjs');
  await writeFile(
    script,
    `
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const modelsFile = ${JSON.stringify(modelsFile)};
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (!msg.method || msg.id === undefined) return;
  const send = (result) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  if (msg.method === 'initialize')
    send({
      protocolVersion: 1,
      agentInfo: { name: 'Mock Qwen Code ACP', version: '0.30.9' },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
    });
  else if (msg.method === 'session/new') {
    const ids = JSON.parse(readFileSync(modelsFile, 'utf8'));
    send({
      sessionId: 'mock-qwen-' + Date.now(),
      models: {
        currentModelId: ids[0],
        availableModels: ids.map((id) => ({ modelId: id, name: id })),
      },
    });
  } else send({});
});
`,
  );
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({
      profiles: [{ profileId: 'qwen-code', kind: 'qwen-code', cwd: root }],
    }),
  );
  const token = 'qwen-recheck-e2e-token-for-gateway';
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
  const installations = {
    discover: async (kind) =>
      kind === 'qwen-code'
        ? { command: process.execPath, args: [script, '--acp'], version: '0.30.9' }
        : undefined,
  };
  const service = await startRuntimeService(config, { harnessInstallations: installations });
  t.after(async () => {
    await service.stop();
  });
  const request = async (path) => {
    const response = await fetch(service.url + path, {
      headers: { authorization: 'Bearer ' + token },
    });
    const value = await response.json();
    if (response.status !== 200)
      throw Object.assign(new Error(JSON.stringify(value)), { status: response.status, value });
    return value;
  };
  const models = async () =>
    (await request('/v1/runtime-profiles/qwen-code/models')).map((model) => model.id);
  return { request, models };
}

test('Qwen Code recheck refreshes models after settings or credential changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-qwen-recheck-'));
  const qwenHome = join(root, 'qwen-home');
  const modelsFile = join(root, 'models.json');
  await mkdir(qwenHome, { recursive: true });
  const settingsPath = join(qwenHome, 'settings.json');
  const original = process.env.QWEN_HOME;
  process.env.QWEN_HOME = qwenHome;
  t.after(async () => {
    if (original === undefined) delete process.env.QWEN_HOME;
    else process.env.QWEN_HOME = original;
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(settingsPath, JSON.stringify({ model: { name: 'first' } }));
  await writeFile(modelsFile, JSON.stringify(['model-a']));
  const { request, models } = await startService(t, root, modelsFile);
  assert.deepEqual(await models(), ['model-a']);

  // An all-kinds Recheck must invalidate the cached Qwen connection after settings change.
  await writeFile(settingsPath, JSON.stringify({ model: { name: 'second' } }));
  await writeFile(modelsFile, JSON.stringify(['model-b']));
  await request('/v1/harness-installations');
  assert.deepEqual(await models(), ['model-b']);

  // A per-kind Recheck must also invalidate when Qwen credentials change.
  await writeFile(join(qwenHome, 'oauth_creds.json'), JSON.stringify({ access_token: 'token' }));
  await writeFile(modelsFile, JSON.stringify(['model-c']));
  await request('/v1/harness-installations/qwen-code/status');
  assert.deepEqual(await models(), ['model-c']);
});
