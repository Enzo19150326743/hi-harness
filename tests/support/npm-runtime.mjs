import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createGatewayClient, createChatClient } from '../../packages/client-sdk/dist/index.js';
import { testDirectory } from './test-directory.mjs';

export const token = randomUUID();
export const other = randomUUID();
export async function runtime(t, installPluginPackage, latestPluginVersion) {
  const root = await testDirectory('hh-installed-');
  const runtimeConfigPath = join(root, 'runtimes.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ profileId: 'default', kind: 'codex', cwd: root }] }),
  );
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      storage: { dataRoot: root },
      accounts: [
        { tenantId: 'test', accountId: 'owner', token, manageHarnesses: true },
        { tenantId: 'test', accountId: 'member', token: other },
      ],
    },
  );
  let service;
  async function start() {
    service = await startRuntimeService(config, { installPluginPackage, latestPluginVersion });
  }
  await start();
  t.after(() => service.stop());
  const gateway = (credential = token, agentId) =>
    createGatewayClient({ baseUrl: service.url, token: credential, agentId });
  const chat = (credential, agentId) =>
    createChatClient({
      request: (path, method = 'GET', body) =>
        gateway(credential, agentId).request(method, path, body),
    });
  const invoke = (name, input) =>
    gateway().request('POST', '/v1/runtime-tools/invoke', {
      name,
      input,
      callId: randomUUID(),
      runId: 'test',
    });
  return {
    gateway,
    chat,
    invoke,
    root,
    get url() {
      return service.url;
    },
    async restart() {
      await service.stop();
      await start();
    },
  };
}
