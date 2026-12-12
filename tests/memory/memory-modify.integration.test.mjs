import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import {
  createChatClient,
  createGatewayClient,
  createMemoryClient,
} from '../../packages/client-sdk/dist/index.js';
import { piInstallations } from '../fixtures/pi-cli.mjs';
import { testDirectory } from '../support/test-directory.mjs';

test('main chat and side chat search, create, rewrite and delete the same memory', async (t) => {
  const dataRoot = await testDirectory('hh-memory-modify-');
  const runtimeConfigPath = join(dataRoot, 'runtime.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ kind: 'pi', profileId: 'pi', cwd: dataRoot }] }),
  );
  const turns = new Map();
  const provider = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model, messages, tools } = JSON.parse(Buffer.concat(chunks));
    const latest = messages.at(-1);
    const text = Array.isArray(latest?.content)
      ? latest.content.map((part) => part.text ?? '').join('\n')
      : latest?.content;
    // The side chat's title request quotes the same user text but offers no memory tools.
    const turn =
      latest?.role === 'user' &&
      [...turns].find(
        ([prompt, request]) =>
          text?.includes(prompt) && tools?.some((tool) => tool.function.name === request.name),
      );
    let delta = { content: 'Processed.' };
    if (turn) {
      const [, request] = turn;
      request.toolNames = tools?.map((tool) => tool.function.name) ?? [];
      delta = {
        tool_calls: [
          {
            index: 0,
            id: request.callId,
            type: 'function',
            function: { name: request.name, arguments: JSON.stringify(request.input) },
          },
        ],
      };
    } else if (latest?.role === 'tool') {
      const request = [...turns.values()].find(({ callId }) => callId === latest.tool_call_id);
      if (request) {
        try {
          request.result = JSON.parse(text.replace(/^Error: /, ''));
        } catch {
          request.result = { unparsed: text };
        }
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [chunk, reason] of [
      [{ role: 'assistant' }, null],
      [delta, null],
      [{}, turn ? 'tool_calls' : 'stop'],
    ]) {
      res.write(
        `data: ${JSON.stringify({
          id: 'memory-tool-fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: chunk, finish_reason: reason }],
        })}\n\n`,
      );
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  let service;
  t.after(async () => {
    try {
      await service?.stop();
    } finally {
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
    }
  });

  const token = 'memory-modify-test-token-'.repeat(2);
  service = await startRuntimeService(
    readConfig(
      { HH_API_TOKEN: token },
      {
        version: 1,
        logLevel: 'silent',
        runtimeConfigPath,
        gateway: { host: '127.0.0.1', port: 0 },
        storage: { dataRoot },
        agent: { config: { workspaceRoot: join(dataRoot, 'agents') } },
        memory: { enabled: true, graph: { enabled: false } },
        models: {
          providers: {
            local: {
              protocol: 'chat-completions',
              model: 'memory-fixture',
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
  const transport = {
    request: (path, method = 'GET', body) => gateway.request(method, path, body),
  };
  const chat = createChatClient(transport);
  const memory = createMemoryClient(transport);
  const main = (await chat.main('pi')).conversationId;
  const side = (await chat.createHistoryDraft('pi', 'memory-sidechat')).conversationId;
  for (const conversationId of [main, side]) {
    await chat.selectRuntime(conversationId, {
      profileId: 'pi',
      model: { provider: 'hh-local', id: 'memory-fixture' },
      permission: 'ask',
    });
  }

  async function call(conversationId, prompt, name, input) {
    const request = { callId: `memory-fixture-${turns.size + 1}`, name, input };
    turns.set(prompt, request);
    await chat.send(conversationId, prompt, request.callId);
    return t.waitFor(
      () => {
        assert.ok(
          request.toolNames?.includes(name),
          `${name} was not offered in ${conversationId}`,
        );
        assert.ok(request.result, `${name} did not return a result for ${prompt}`);
        return request.result;
      },
      { timeout: 12_000 },
    );
  }

  const title = 'Release updates';
  const first = 'Release updates should start with open checks.';
  const revised = 'Release updates should start with blockers.';
  const created = await call(main, 'Remember my release update preference.', 'memory_modify', {
    operation: 'create',
    type: 'observation',
    title,
    content: first,
  });
  assert.equal(created.status, 'created');
  const { memoryId, revision } = created;
  const library = () => gateway.request('GET', '/v1/memory-documents');
  assert.ok((await library()).items.some((entry) => entry.memoryId === memoryId));
  const readPath = `local/generated:${memoryId}`;
  const search = await call(
    side,
    'Find my saved release update preference.',
    'memory_search_local',
    {
      query: title,
    },
  );
  assert.deepEqual(search.items, [
    { memoryId, revision, title, content: first, type: 'observation', readPath },
  ]);

  const updated = await call(side, 'Rewrite my release update preference.', 'memory_modify', {
    operation: 'update',
    memoryId,
    expectedRevision: revision,
    content: revised,
  });
  assert.equal(updated.status, 'updated');
  assert.ok(updated.revision > revision);
  const read = await call(main, 'Read my revised release update preference.', 'memory_get', {
    path: readPath,
  });
  assert.equal(read.text, revised);
  assert.equal(read.revision, updated.revision);
  const indexed = await memory.recall({ query: 'blockers', mode: 'keyword' });
  assert.ok(indexed.items.some(({ content }) => content === revised));

  const stale = await call(main, 'Try deleting the old revision.', 'memory_modify', {
    operation: 'delete',
    memoryId,
    expectedRevision: revision,
  });
  assert.equal(stale.error, 'conflict');
  const deleted = await call(side, 'Forget my release update preference.', 'memory_modify', {
    operation: 'delete',
    memoryId,
    expectedRevision: updated.revision,
  });
  assert.deepEqual(deleted, { status: 'deleted', memoryId });
  assert.deepEqual((await memory.recall({ query: 'blockers', mode: 'keyword' })).items, []);
  assert.ok(!(await library()).items.some((entry) => entry.memoryId === memoryId));
});
