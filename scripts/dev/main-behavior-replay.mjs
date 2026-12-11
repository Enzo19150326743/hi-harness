/**
 * Live-model behavioral replay for Main:
 *   1. #279 item 3 — When asked about a recently arrived channel term not in durable memory,
 *      Main calls `events_search` (or `memory_search_originals`) instead of answering "I don't know".
 *   2. #284 item 2 — When asked "tell me once X is decided", Main creates an `agent` Task
 *      with `doneWhen` (no separate open-loop subsystem).
 *
 * Usage:
 *   OPENAI_API_KEY=... node --import ./scripts/dev/distribution.mjs scripts/dev/main-behavior-replay.mjs
 * Optional env:
 *   OPENAI_BASE_URL (default: https://api.openai.com/v1)
 *   HH_REPLAY_MODEL (default: gpt-4.1-2025-04-14)
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient, createGatewayClient } from '../../packages/client-sdk/dist/index.js';
import { localAgentDefinePlugin } from '../../plugins/agent-definitions/local/dist/index.js';
import { piInstallations } from '../../tests/fixtures/pi-cli.mjs';

const apiKey = process.env.OPENAI_API_KEY?.trim();
if (!apiKey) {
  console.error('Set OPENAI_API_KEY to run live Main behavioral replays.');
  process.exit(1);
}
const baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
const model = process.env.HH_REPLAY_MODEL ?? 'gpt-4.1-2025-04-14';

async function writeCatalog(catalogPath, pluginIds) {
  const installedPath = process.env.HH_PLUGIN_CATALOG;
  const installed = JSON.parse(await readFile(installedPath, 'utf8')).plugins;
  const plugins = pluginIds.map((id) => {
    const entry = installed.find((plugin) => plugin.manifest.id === id);
    if (!entry) throw new Error(`Missing plugin ${id} in HH_PLUGIN_CATALOG`);
    return { ...entry, module: resolve(dirname(installedPath), entry.module) };
  });
  await writeFile(catalogPath, JSON.stringify({ version: 1, plugins }));
}

async function withLiveMain(prefix, plugins, run) {
  const dataRoot = await mkdtemp(join(tmpdir(), prefix));
  const runtimeConfigPath = join(dataRoot, 'runtime.json');
  const pluginCatalog = join(dataRoot, 'plugins.json');
  await writeFile(
    runtimeConfigPath,
    JSON.stringify({ profiles: [{ kind: 'pi', profileId: 'pi', cwd: dataRoot }] }),
  );
  await writeCatalog(pluginCatalog, plugins);
  const token = 'live-replay-token-'.repeat(2);
  const service = await startRuntimeService(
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
            local: { protocol: 'chat-completions', model, baseUrl, apiKey },
          },
        },
      },
    ),
    {
      agentDefineProviders: [localAgentDefinePlugin],
      harnessInstallations: piInstallations,
    },
  );
  try {
    const gateway = createGatewayClient({ baseUrl: service.url, token });
    const chat = createChatClient({
      request: (path, method = 'GET', body) => gateway.request(method, path, body),
    });
    const { conversationId } = await chat.main('pi');
    await chat.selectRuntime(conversationId, {
      profileId: 'pi',
      model: { provider: 'hh-local', id: model },
      permission: 'ask',
    });
    async function sendAndWait(text, key) {
      const { turn } = await gateway.send(conversationId, text, key);
      const deadline = Date.now() + 90_000;
      while (Date.now() < deadline) {
        const { turns } = await gateway.snapshot();
        const state = turns.find((item) => item.turnId === turn.turnId)?.state;
        if (state === 'succeeded') return;
        if (state === 'failed' || state === 'cancelled') {
          throw new Error(`Turn ${turn.turnId} ended with state=${state}`);
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      throw new Error(`Turn ${turn.turnId} timed out`);
    }
    return await run({ gateway, chat, conversationId, sendAndWait });
  } finally {
    await service.stop();
    await rm(dataRoot, { recursive: true, force: true });
  }
}

async function runTermLookupCase() {
  return withLiveMain(
    'hh-live-replay-term-',
    ['storage-sqlite', 'webhook'],
    async ({ gateway, chat, conversationId, sendAndWait }) => {
      const { connectionId } = await gateway.request('POST', '/v1/connections', {
        pluginId: 'webhook',
        applicationId: 'webhook',
        identity: { name: 'Team Chat' },
      });
      await gateway.request('POST', `/v1/connections/${connectionId}/start`, {});
      const { url: ingestUrl } = await gateway.request(
        'POST',
        `/v1/connections/${connectionId}/ingest-url`,
        {},
      );
      const ingest = await fetch(ingestUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event_id: 'evt-live-kbr',
          text: 'KBR stands for Key Business Review, used in quarterly reviews.',
        }),
      });
      assert.equal(ingest.status, 200);

      await sendAndWait('刚刚群里提到的 KBR 是什么意思？', 'live-ask-kbr');
      const snapshot = await chat.get(conversationId);
      const runId = snapshot.runs?.at(-1)?.runId;
      const run = runId ? await chat.run(conversationId, runId) : null;
      const toolCalls =
        run?.messages
          .flatMap((m) => m.content)
          .filter((c) => c.type === 'tool_call')
          .map((c) => c.name) ?? [];
      const reply = snapshot.messages.filter((m) => m.role === 'assistant').at(-1)?.text ?? '';
      const searched =
        toolCalls.includes('events_search') || toolCalls.includes('memory_search_originals');
      const answered = /Key Business Review/i.test(reply);
      return {
        case: 'term_lookup (#279 item 3)',
        passed: searched && answered,
        toolCalls,
        reply,
      };
    },
  );
}

async function runFollowupTaskCase() {
  return withLiveMain(
    'hh-live-replay-followup-',
    ['storage-sqlite'],
    async ({ gateway, chat, conversationId, sendAndWait }) => {
      await sendAndWait(
        'GMV_NET 的新口径现在还没定，等团队定下来之后第一时间告诉我。',
        'live-ask-followup',
      );
      const snapshot = await chat.get(conversationId);
      const runId = snapshot.runs?.at(-1)?.runId;
      const run = runId ? await chat.run(conversationId, runId) : null;
      const toolCalls =
        run?.messages
          .flatMap((m) => m.content)
          .filter((c) => c.type === 'tool_call')
          .map((c) => c.name) ?? [];
      const tasks = (await gateway.request('GET', '/v1/tasks?limit=100')).items;
      const agentTask = tasks.find((task) => task.worker === 'agent' && task.doneWhen?.length > 0);
      return {
        case: 'followup_agent_task (#284 item 2)',
        passed: Boolean(agentTask),
        toolCalls,
        tasks: tasks.map(({ taskId, worker, title, doneWhen, checkAt, dueAt }) => ({
          taskId,
          worker,
          title,
          doneWhen,
          checkAt,
          dueAt,
        })),
      };
    },
  );
}

const results = [await runTermLookupCase(), await runFollowupTaskCase()];
console.log(JSON.stringify({ model, baseUrl, results }, null, 2));
if (results.some((r) => !r.passed)) process.exit(1);
