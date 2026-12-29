import { piInstallations } from '../fixtures/pi-cli.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createGatewayClient, createChatClient } from '../../packages/client-sdk/dist/index.js';

function streamModel(res, model, output) {
  const tool = output.name;
  const id = tool || 'final';
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id,
            type: 'function',
            function: { name: tool, arguments: JSON.stringify(output.args) },
          },
        ],
      }
    : { content: output.text };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [value, reason] of [
    [{ role: 'assistant' }, null],
    [delta, null],
    [{}, tool ? 'tool_calls' : 'stop'],
  ]) {
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'cmpl-fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: value, finish_reason: reason }],
        }) +
        '\n\n',
    );
  }
  res.end('data: [DONE]\n\n');
}

test(
  'Pi generates and presents an image using the installed image plugin and an independent endpoint',
  { timeout: 18000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-image-plugin-'));
    let service;
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a89sAAAAASUVORK5CYII=';
    let imageRequests = 0;
    let listRequests = 0;
    let catalog = { data: [{ id: 'image-fixture' }] };
    const errors = [];
    const provider = createServer(async (req, res) => {
      try {
        if (req.method === 'GET' && req.url === '/images-api/models') {
          listRequests++;
          if (req.headers.authorization !== 'Bearer test-image-key') {
            res.writeHead(401).end();
            return;
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(catalog));
          return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks));
        if (req.url === '/images-api/images/generations') {
          assert.equal(req.headers.authorization, 'Bearer test-image-key');
          assert.deepEqual(body, { model: 'image-fixture', prompt: 'a red kite', n: 1 });
          imageRequests++;
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ data: [{ b64_json: png }] }));
          return;
        }
        assert.equal(req.url, '/v1/chat/completions');
        assert.equal(body.model, 'chat-fixture');
        assert.ok(body.tools.some((tool) => tool.function.name === 'generate_image'));
        const reply = body.messages.filter((message) => message.role === 'tool').at(-1);
        let output = { text: 'Kite delivered.' };
        if (!reply) output = { name: 'generate_image', args: { prompt: 'a red kite' } };
        else if (reply.tool_call_id === 'generate_image') {
          const { path } = JSON.parse(reply.content);
          assert.ok(path.endsWith('.png'));
          output = {
            name: 'request_output',
            args: {
              reason: 'direct_reply',
              content: {
                type: 'artifacts',
                data: {
                  artifacts: [
                    { type: 'image', title: 'Kite', description: 'A red kite', ref: path },
                  ],
                },
              },
            },
          };
        }
        if (reply?.tool_call_id === 'request_output') assert.match(reply.content, /written/);
        streamModel(res, body.model, output);
      } catch (error) {
        errors.push(String(error));
        res.writeHead(400).end(String(error));
      }
    });
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      await service?.stop();
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    const runtimeConfigPath = join(root, 'runtime.json');
    await writeFile(
      runtimeConfigPath,
      JSON.stringify({ profiles: [{ kind: 'pi', profileId: 'pi', cwd: root }] }),
    );
    const token = randomUUID();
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
          models: {
            providers: {
              local: {
                protocol: 'chat-completions',
                model: 'chat-fixture',
                baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
                apiKey: 'fixture',
              },
            },
          },
        },
      ),
      { harnessInstallations: piInstallations },
    );
    const gateway = createGatewayClient({ baseUrl: service.url, token });
    const chat = createChatClient({
      request: (path, method = 'GET', body) => gateway.request(method, path, body),
    });
    const route = '/v1/plugins/openai-images/http/settings';
    const available = async () =>
      (await gateway.request('GET', '/v1/runtime-extension')).tools.some(
        (tool) => tool.name === 'generate_image',
      );
    assert.equal(await gateway.request('GET', route), null);
    assert.equal(await available(), false);
    const config = {
      enabled: true,
      expectedRevision: null,
      model: 'image-fixture',
      baseUrl: `http://127.0.0.1:${provider.address().port}/images-api`,
      apiKey: 'test-image-key',
    };
    const modelsRoute = '/v1/plugins/openai-images/http/models';
    await assert.rejects(
      gateway.request('POST', modelsRoute, { baseUrl: config.baseUrl, apiKey: 'invalid' }),
    );
    assert.deepEqual(
      await gateway.request('POST', modelsRoute, {
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
      }),
      ['image-fixture'],
    );
    await assert.rejects(gateway.request('POST', route, { ...config, model: 'missing' }));
    const saved = await gateway.request('POST', route, config);
    assert.equal(saved.hasApiKey, true);
    assert.equal(await available(), true);
    assert.ok(!JSON.stringify(saved).includes(config.apiKey));
    catalog = {
      models: [
        { slug: 'image-fixture' },
        { slug: ' image-new ', display_name: 'New image' },
        { slug: 'image-new' },
      ],
    };
    const names = [['image-new', 'New image']];
    assert.deepEqual(
      await gateway.request('POST', modelsRoute, { baseUrl: config.baseUrl, includeNames: true }),
      { models: ['image-fixture', 'image-new'], modelNames: names },
    );
    const beforeRead = listRequests;
    assert.deepEqual(saved.models, ['image-fixture']);
    assert.deepEqual(await gateway.request('GET', route), saved);
    assert.equal(listRequests, beforeRead);
    const refreshed = await gateway.request('POST', modelsRoute + '/refresh', {
      expectedRevision: saved.revision,
    });
    assert.deepEqual(refreshed.models, ['image-fixture', 'image-new']);
    assert.deepEqual(refreshed.modelNames, names);
    assert.equal(refreshed.model, saved.model);
    assert.deepEqual(await gateway.request('GET', route), refreshed);
    assert.equal(listRequests, beforeRead + 1);
    const conversation = await chat.main('pi');
    await chat.selectRuntime(conversation.conversationId, {
      profileId: 'pi',
      model: { provider: 'hh-local', id: 'chat-fixture' },
      permission: 'ask',
    });
    await chat.send(conversation.conversationId, 'Generate and show me a red kite.', 'draw-kite');
    let latest;
    try {
      await t.waitFor(
        async () => {
          latest = await chat.get(conversation.conversationId);
          assert.ok(['succeeded', 'failed'].includes(latest.status));
        },
        { timeout: 12000, interval: 40 },
      );
    } finally {
      assert.deepEqual(errors, []);
    }
    assert.equal(latest.status, 'succeeded', JSON.stringify(latest.runs.at(-1)));
    assert.equal(imageRequests, 1);
    const [item] = latest.artifacts;
    assert.equal(item.title, 'Kite');
    assert.deepEqual(await chat.previewArtifact(conversation.conversationId, item.id), {
      kind: 'image',
      mimeType: 'image/png',
      base64: png,
    });
    const { apiKey, ...withoutKey } = config;
    const disabled = await gateway.request('POST', route, {
      ...withoutKey,
      enabled: false,
      expectedRevision: refreshed.revision,
    });
    assert.equal(disabled.hasApiKey, true);
    assert.equal(disabled.enabled, false);
    assert.equal(await available(), false);
  },
);
