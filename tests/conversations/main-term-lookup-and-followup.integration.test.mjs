import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';
import { localAgentDefinePlugin } from '../../plugins/agent-definitions/local/dist/index.js';
import { piInstallations } from '../fixtures/pi-cli.mjs';
import { testDirectory } from '../support/test-directory.mjs';

async function writeCatalog(catalogPath, pluginIds) {
  const installedPath = process.env.HH_PLUGIN_CATALOG;
  const installed = JSON.parse(await readFile(installedPath, 'utf8')).plugins;
  const selected = pluginIds.map((id) => {
    const entry = installed.find((plugin) => plugin.manifest.id === id);
    assert.ok(entry, `missing plugin ${id} in catalog`);
    return { ...entry, module: resolve(dirname(installedPath), entry.module) };
  });
  await writeFile(catalogPath, JSON.stringify({ version: 1, plugins: selected }));
}

function writeSseTurn(res, model, toolCall, content = 'Done.') {
  const delta = toolCall
    ? {
        tool_calls: [
          {
            index: 0,
            id: toolCall[0],
            type: 'function',
            function: { name: toolCall[1], arguments: JSON.stringify(toolCall[2]) },
          },
        ],
      }
    : { content };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const [value, reason] of [
    [{ role: 'assistant' }, null],
    [delta, null],
    [{}, toolCall ? 'tool_calls' : 'stop'],
  ]) {
    res.write(
      `data: ${JSON.stringify({
        id: 'main-replay-fixture',
        object: 'chat.completion.chunk',
        created: 1,
        model,
        choices: [{ index: 0, delta: value, finish_reason: reason }],
      })}\n\n`,
    );
  }
  res.end('data: [DONE]\n\n');
}

function messageText(message) {
  if (!message) return '';
  const { content } = message;
  return Array.isArray(content)
    ? content.map((part) => part.text ?? '').join('\n')
    : String(content ?? '');
}

async function startMainHarness(t, { name, plugins, onCompletion }) {
  const dataRoot = await testDirectory(name);
  const runtimeConfigPath = join(dataRoot, 'runtime.json');
  const pluginCatalog = join(dataRoot, 'plugins.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ kind: 'pi', profileId: 'pi', cwd: dataRoot }] }),
  );
  await writeCatalog(pluginCatalog, plugins);

  const provider = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    onCompletion(body, res);
  });
  await new Promise((resolveListen) => provider.listen(0, '127.0.0.1', resolveListen));

  const token = 'main-replay-test-token-'.repeat(2);
  let service;
  t.after(async () => {
    try {
      await service?.stop();
    } catch (error) {
      t.diagnostic(inspect(error, { depth: 5 }));
      throw error;
    } finally {
      provider.closeAllConnections();
      await new Promise((resolveClose, reject) =>
        provider.close((error) => (error ? reject(error) : resolveClose())),
      );
    }
  });

  service = await startRuntimeService(
    readConfig(
      { HH_API_TOKEN: token },
      {
        version: 1,
        logLevel: 'silent',
        pluginCatalog,
        runtimeConfigPath,
        gateway: { host: '127.0.0.1', port: 0 },
        storage: { dataRoot },
        agent: { config: { workspaceRoot: join(dataRoot, 'agents') } },
        memory: { enabled: true, graph: { enabled: false } },
        models: {
          providers: {
            local: {
              protocol: 'chat-completions',
              model: 'replay-fixture',
              baseUrl: `http://127.0.0.1:${provider.address().port}/v1`,
              apiKey: 'fixture',
            },
          },
        },
      },
    ),
    {
      agentDefineProviders: [localAgentDefinePlugin],
      harnessInstallations: piInstallations,
    },
  );

  const gateway = createGatewayClient({ baseUrl: service.url, token });
  const transport = {
    request: (path, method = 'GET', body) => gateway.request(method, path, body),
  };
  const chat = createChatClient(transport);
  const { conversationId } = await chat.main('pi');
  await chat.selectRuntime(conversationId, {
    profileId: 'pi',
    model: { provider: 'hh-local', id: 'replay-fixture' },
    permission: 'ask',
  });

  async function sendAndWait(text, key) {
    const { turn } = await gateway.send(conversationId, text, key);
    await t.waitFor(
      async () => {
        const { turns } = await gateway.snapshot();
        assert.equal(turns.find(({ turnId }) => turnId === turn.turnId)?.state, 'succeeded');
      },
      { timeout: 10_000 },
    );
  }

  return { service, gateway, chat, conversationId, sendAndWait };
}

test('Main finds a newly arrived unprocessed channel term via events_search without leaking raw events into automatic recall', async (t) => {
  const systemPrompts = [];
  const userInputs = [];
  const toolsSeen = new Set();
  const searchOutputs = [];

  const harness = await startMainHarness(t, {
    name: 'hh-main-pending-event-lookup-',
    plugins: ['storage-sqlite', 'webhook'],
    onCompletion({ model, messages, tools }, res) {
      for (const tool of tools ?? []) toolsSeen.add(tool.function.name);
      const system = messages.find((m) => m.role === 'system');
      if (system && !systemPrompts.length) systemPrompts.push(messageText(system));
      const latest = messages.at(-1);
      if (latest?.role === 'user') {
        userInputs.push(messageText(latest));
        return writeSseTurn(res, model, ['search-kbr', 'events_search', { query: 'KBR' }]);
      }
      if (latest?.tool_call_id === 'search-kbr') {
        const output = messageText(latest);
        searchOutputs.push(output);
        return writeSseTurn(res, model, [
          'reply-kbr',
          'request_output',
          {
            reason: 'direct_reply',
            content: {
              type: 'text',
              text: 'According to the recent webhook message, KBR stands for Key Business Review.',
            },
          },
        ]);
      }
      return writeSseTurn(res, model, undefined, 'Done.');
    },
  });

  const { connectionId } = await harness.gateway.request('POST', '/v1/connections', {
    pluginId: 'webhook',
    applicationId: 'webhook',
    identity: { name: 'Team Chat' },
  });
  await harness.gateway.request('POST', `/v1/connections/${connectionId}/start`, {});
  const { url: ingestUrl } = await harness.gateway.request(
    'POST',
    `/v1/connections/${connectionId}/ingest-url`,
    {},
  );
  const ingestReply = await fetch(ingestUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      event_id: 'evt-kbr-definition',
      text: 'KBR stands for Key Business Review, used in quarterly planning.',
    }),
  });
  assert.equal(ingestReply.status, 200);
  const [receipt] = await ingestReply.json();
  assert.equal(receipt.status, 'persisted');

  const storedEvent = await harness.gateway.request('GET', `/v1/events/${receipt.eventId}`);
  assert.equal(storedEvent.evaluation, null);

  await harness.sendAndWait('What does KBR mean?', 'ask-kbr');

  assert.equal(userInputs.length, 1);
  // Automatic recall stays limited to durable memory and does not inject the unprocessed event.
  assert.ok(!userInputs[0].includes('Key Business Review'));
  assert.ok(toolsSeen.has('events_search'), [...toolsSeen].join(','));
  assert.ok(toolsSeen.has('memory_search_originals'), [...toolsSeen].join(','));
  assert.match(systemPrompts[0] ?? '', /events_search/);
  assert.equal(searchOutputs.length, 1);
  assert.match(searchOutputs[0], /Key Business Review/);

  const snapshot = await harness.chat.get(harness.conversationId);
  const reply = snapshot.messages.filter((m) => m.role === 'assistant').at(-1);
  assert.match(reply?.text ?? '', /Key Business Review/);

  await t.waitFor(async () => assert.equal(await harness.service.tryPauseForRestart(), true), {
    timeout: 10_000,
  });
});

test('Main tracks an explicit open follow-up as an agent Task with doneWhen and delivers completion via request_output', async (t) => {
  const systemPrompts = [];
  const toolsSeen = new Set();
  let createdTaskId;
  let createdTaskRevision;
  let turn = 0;

  const harness = await startMainHarness(t, {
    name: 'hh-main-followup-agent-task-',
    plugins: ['storage-sqlite'],
    onCompletion({ model, messages, tools }, res) {
      for (const tool of tools ?? []) toolsSeen.add(tool.function.name);
      const system = messages.find((m) => m.role === 'system');
      if (system && !systemPrompts.length) systemPrompts.push(messageText(system));
      const latest = messages.at(-1);
      if (latest?.role === 'user') {
        turn++;
        if (turn === 1) {
          return writeSseTurn(res, model, [
            'create-followup-task',
            'tasks_create',
            {
              worker: 'agent',
              title: 'Follow up on GMV_NET metric definition and notify user',
              description:
                'Track the finalized GMV_NET metric definition and report back once confirmed.',
              doneWhen: ['GMV_NET metric definition is finalized and delivered to the user'],
              checkAt: { date: '2026-12-18', time: '15:00' },
              dueAt: null,
            },
          ]);
        }
        return writeSseTurn(res, model, [
          'complete-followup-task',
          'tasks_edit',
          {
            taskId: createdTaskId,
            expectedRevision: createdTaskRevision,
            patch: { state: 'done' },
          },
        ]);
      }
      if (latest?.tool_call_id === 'create-followup-task') {
        const created = JSON.parse(messageText(latest));
        createdTaskId = created.taskId;
        createdTaskRevision = created.revision;
        return writeSseTurn(res, model, [
          'ack-followup-task',
          'request_output',
          {
            reason: 'direct_reply',
            content: {
              type: 'text',
              text: 'Got it. I created an agent follow-up task and will report back once GMV_NET is finalized.',
            },
          },
        ]);
      }
      if (latest?.tool_call_id === 'complete-followup-task') {
        return writeSseTurn(res, model, [
          'deliver-followup-result',
          'request_output',
          {
            reason: 'direct_reply',
            content: {
              type: 'text',
              text: 'GMV_NET is now finalized: gross GMV minus cancellations and refunds.',
            },
          },
        ]);
      }
      return writeSseTurn(res, model, undefined, 'Done.');
    },
  });

  await harness.sendAndWait(
    'Tell me once the GMV_NET metric definition is decided.',
    'ask-followup-gmv-net',
  );

  assert.ok(toolsSeen.has('tasks_create'), [...toolsSeen].join(','));
  assert.ok(toolsSeen.has('tasks_edit'), [...toolsSeen].join(','));
  assert.ok(toolsSeen.has('tasks_list'), [...toolsSeen].join(','));
  assert.ok(toolsSeen.has('request_output'), [...toolsSeen].join(','));
  assert.match(systemPrompts[0] ?? '', /agent Task/);
  assert.ok(createdTaskId);

  const taskList = await harness.gateway.request('GET', '/v1/tasks?limit=100');
  const created = taskList.items.find((item) => item.taskId === createdTaskId);
  assert.ok(created, 'agent follow-up task should be persisted');
  assert.equal(created.worker, 'agent');
  assert.equal(created.state, 'open');
  assert.equal(created.goalId, null);
  assert.equal(created.conversationId, harness.conversationId);
  assert.deepEqual(created.doneWhen, [
    'GMV_NET metric definition is finalized and delivered to the user',
  ]);
  assert.ok(created.checkAt);
  assert.equal(created.dueAt, null);

  // No dedicated Goal was needed for a standalone follow-up question.
  const goals = await harness.gateway.request('GET', '/v1/goals');
  assert.equal(goals.items.length, 0);

  await harness.sendAndWait(
    'Finance finalized GMV_NET: gross GMV minus cancellations and refunds.',
    'resolve-followup-gmv-net',
  );

  const completed = await harness.chat.task(createdTaskId);
  assert.equal(completed.state, 'done');
  const snapshot = await harness.chat.get(harness.conversationId);
  const finalReply = snapshot.messages.filter((m) => m.role === 'assistant').at(-1);
  assert.match(finalReply?.text ?? '', /gross GMV minus cancellations and refunds/);

  await t.waitFor(async () => assert.equal(await harness.service.tryPauseForRestart(), true), {
    timeout: 10_000,
  });
});
