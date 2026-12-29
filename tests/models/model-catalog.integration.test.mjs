import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createChatClient, createGatewayClient } from '@hi-harness/client-sdk';
import { selectRuntimeModel } from '@hi-harness/contracts/model';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { sendSyntheticResponse } from '../../packages/harness-adapter/tests/responses-fixture.mjs';
import { piInstallations } from '../fixtures/pi-cli.mjs';

for (const kind of ['pi', 'codex'])
  test(
    `${kind} keeps the custom provider label in settings and sends the discovered slug to Responses`,
    {
      skip: kind === 'codex' && process.env.HH_NATIVE_CODEX !== '1',
      timeout: 60000,
    },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'hh-model-catalog-'));
      const token = randomUUID();
      const apiKey = 'fixture-key';
      const models = [];
      const provider = createServer(async (req, res) => {
        if (req.headers.authorization !== 'Bearer ' + apiKey) return res.writeHead(401).end();
        if (req.method === 'GET' && req.url === '/models')
          return res.end(JSON.stringify({ data: [{ id: 'deployment' }] }));
        if (req.method === 'GET' && req.url === '/v1/models')
          return res.end(
            JSON.stringify({
              models: [
                { slug: ' gpt-5.4-mini ', display_name: ' Mini ' },
                { slug: 'gpt-5.4-mini' },
              ],
            }),
          );
        if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end();
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        models.push(body.model);
        const delivered = body.input.some((item) => item.type === 'function_call_output');
        sendSyntheticResponse(
          res,
          delivered
            ? {
                type: 'message',
                id: 'msg_fixture',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
              }
            : {
                type: 'function_call',
                id: 'fc_reply',
                name: 'request_output',
                call_id: 'reply',
                arguments: JSON.stringify({
                  reason: 'direct_reply',
                  content: { type: 'text', text: 'Ready.' },
                }),
              },
          'resp_' + models.length,
        );
      });
      await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
      let service;
      t.after(async () => {
        await service?.stop();
        provider.closeAllConnections();
        await new Promise((resolve) => provider.close(resolve));
        await rm(root, { recursive: true, force: true, maxRetries: 5 });
      });
      const runtimeConfigPath = join(root, 'runtime.json');
      await writeFile(
        runtimeConfigPath,
        JSON.stringify({
          profiles: [
            {
              kind,
              profileId: kind,
              cwd: root,
              ...(kind === 'codex' && { codexHome: root, model: 'gpt-5.4' }),
            },
          ],
        }),
      );
      service = await startRuntimeService(
        readConfig(
          {},
          {
            version: 1,
            logLevel: 'silent',
            storage: { dataRoot: root },
            gateway: { port: 0 },
            agent: { config: { workspaceRoot: join(root, 'workspaces') } },
            accounts: [{ tenantId: 'test', accountId: 'owner', token }],
            runtimeConfigPath,
          },
        ),
        kind === 'pi' ? { harnessInstallations: piInstallations } : {},
      );
      const gateway = createGatewayClient({ baseUrl: service.url, token });
      const chat = createChatClient({
        request: (path, method = 'GET', body) => gateway.request(method, path, body),
      });
      const url = 'http://127.0.0.1:' + provider.address().port;
      const credentials = { baseUrl: url + '/v1/', apiKey };
      assert.deepEqual(await chat.discoverGptModels({ baseUrl: url, apiKey }), ['deployment']);
      assert.deepEqual(await chat.discoverGptModels(credentials), ['gpt-5.4-mini']);
      const catalog = await chat.discoverModelCatalog(credentials);
      assert.deepEqual(catalog, [{ id: 'gpt-5.4-mini', name: 'Mini' }]);
      const saved = await chat.saveModelConfiguration({
        ...credentials,
        id: randomUUID(),
        expectedRevision: null,
        protocol: 'responses',
        name: catalog[0].name,
        model: catalog[0].id,
      });
      const { conversationId } = await chat.main(kind);
      const selected = (await chat.models(kind)).find((item) => item.configurationId === saved.id);
      assert.equal(selected.id, 'gpt-5.4-mini');
      assert.equal(selected.name, 'Mini');
      await chat.selectRuntime(conversationId, {
        profileId: kind,
        model: selectRuntimeModel(selected),
        permission: 'ask',
      });
      await chat.send(conversationId, 'Say ready.', 'model-catalog-test');
      await t.waitFor(
        async () => {
          assert.equal((await chat.get(conversationId)).status, 'succeeded');
        },
        { timeout: 20000, interval: 100 },
      );
      assert.deepEqual(models, ['gpt-5.4-mini', 'gpt-5.4-mini']);
    },
  );
