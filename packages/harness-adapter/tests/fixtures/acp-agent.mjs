import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const start = new Map();
const unresponsive = new Set();
const cancelWithError = new Set();
const modelBySession = new Map();
const effortBySession = new Map();
const peerName = process.argv[2] === 'acp' ? 'test-acp' : process.argv[2];
const models = [
  { value: 'fixture-default', name: 'Fixture Default' },
  { value: 'fixture-alternate', name: 'Fixture Alternate' },
];
const servers = new Map();
let mcpId = 0;
let rollbackRejections = Number(process.env.ACP_FIXTURE_REJECT_ROLLBACKS ?? 0);
async function rpc(server, method, params = {}) {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++mcpId, method, params }),
  });
  const body = await response.text();
  const data = body.startsWith('{') ? body : body.match(/^data: (.+)$/m)?.[1];
  if (!response.ok || !data) throw new Error('Fixture MCP transport failed');
  const { result, error } = JSON.parse(data);
  if (error || result.isError)
    throw new Error('Fixture MCP request failed: ' + JSON.stringify(error ?? result.content));
  return result;
}
async function maybeRequestOutput(sessionId, text) {
  const server = servers.get(sessionId);
  if (server && (await rpc(server, 'tools/list')).tools.some((t) => t.name === 'request_output')) {
    await rpc(server, 'tools/call', {
      name: 'request_output',
      arguments: { reason: 'direct_reply', content: { type: 'text', text } },
    });
  }
}
const efforts = [
  { value: 'off', name: 'Off' },
  { value: 'low', name: 'Low' },
  { value: 'high', name: 'High' },
  { value: 'max', name: 'Max' },
];
let next = 0;
let compaction = false;
let neighborPrompt;
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}
function update(sessionId, update) {
  send({ method: 'session/update', params: { sessionId, update } });
}
function configuration(sessionId) {
  return [
    {
      id: 'model-selector',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: modelBySession.get(sessionId) ?? models[0].value,
      options: models,
    },
    {
      id: 'reasoning_effort',
      category: 'thought_level',
      name: 'Reasoning effort',
      type: 'select',
      currentValue: effortBySession.get(sessionId) ?? 'high',
      options: efforts,
    },
  ];
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method && process.env.ACP_FIXTURE_REQUEST_LOG)
    appendFileSync(process.env.ACP_FIXTURE_REQUEST_LOG, method + '\n');
  if (method === 'initialize') {
    compaction = !!params.clientCapabilities?.session?.compaction;
    send({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: {
          name: peerName,
          version: '1.0',
        },
        agentCapabilities: {
          mcpCapabilities: { http: true },
          promptCapabilities: {
            image: process.env.ACP_FIXTURE_IMAGE === '1',
            audio: false,
            embeddedContext: false,
          },
          sessionCapabilities: {
            resume: {},
            close: {},
            list: {},
            ...(peerName === 'OpenCode' && { fork: {} }),
          },
        },
      },
    });
  } else if (method === 'session/new' || method === 'session/fork') {
    const sessionId =
      method === 'session/fork' ? 'ses_fork_' + ++next : 'session-' + process.pid + '-' + ++next;
    servers.set(sessionId, params.mcpServers?.[0]);
    send({ id, result: { sessionId, configOptions: configuration(sessionId) } });
  } else if (method === 'session/list') {
    const cwd =
      params?.cwd ?? (params?.cursor === 'page-2' ? '/projects/archive' : '/projects/current');
    if (params?.cursor === 'page-2') {
      send({
        id,
        result: {
          sessions: [
            {
              sessionId: 'history-page-2-session',
              cwd,
              ...(process.env.ACP_FIXTURE_UNTITLED ? {} : { title: 'Second page DSH session' }),
              updatedAt: '2026-12-09T02:00:00.000Z',
            },
          ],
        },
      });
    } else {
      send({
        id,
        result: {
          sessions: [
            {
              sessionId: 'history-page-1-session',
              cwd,
              title: 'First page DSH session',
              updatedAt: '2026-12-09T01:00:00.000Z',
            },
          ],
          nextCursor: 'page-2',
        },
      });
    }
  } else if (method === 'session/resume') {
    servers.set(params.sessionId, params.mcpServers?.[0]);
    send({ id, result: { configOptions: configuration(params.sessionId) } });
  } else if (method === 'session/close') {
    servers.delete(params.sessionId);
    send({ id, result: {} });
  } else if (method === 'session/set_config_option') {
    if (
      rollbackRejections > 0 &&
      params.configId === 'model-selector' &&
      params.value === 'fixture-default' &&
      modelBySession.get(params.sessionId) === 'fixture-alternate'
    ) {
      rollbackRejections--;
      send({ id, error: { code: -32602, message: 'Fixture rollback rejected' } });
    } else if (
      params.configId === 'model-selector' &&
      models.some(({ value }) => value === params.value) &&
      process.env.ACP_FIXTURE_REJECT_MODEL !== params.value
    ) {
      modelBySession.set(params.sessionId, params.value);
      if (process.env.ACP_FIXTURE_RESET_EFFORT_ON_MODEL === '1')
        effortBySession.set(params.sessionId, 'high');
      send({ id, result: { configOptions: configuration(params.sessionId) } });
    } else if (
      params.configId === 'reasoning_effort' &&
      efforts.some(({ value }) => value === params.value) &&
      process.env.ACP_FIXTURE_REJECT_EFFORT !== params.value
    ) {
      effortBySession.set(params.sessionId, params.value);
      send({ id, result: { configOptions: configuration(params.sessionId) } });
    } else {
      send({ id, error: { code: -32602, message: 'Invalid fixture model option' } });
    }
  } else if (method === 'session/prompt') {
    const { sessionId, prompt } = params;
    const textBlocks = prompt.filter((block) => block.type === 'text');
    const lastText = textBlocks.at(-1)?.text ?? '';
    const input =
      peerName === 'OpenCode'
        ? lastText.replace(/^\n\[hi-harness input [0-9a-f-]{36} chars \d+\]\n/, '')
        : lastText;
    const richBlocks = prompt.filter((block) => block.type !== 'text');
    start.set(sessionId, id);
    const server = servers.get(sessionId);
    if (process.argv[3]?.endsWith('.jsonl'))
      appendFileSync(process.argv[3], JSON.stringify(prompt) + '\n');
    if (peerName === 'OpenCode' && input === 'cache-write') {
      send({
        id,
        result: {
          stopReason: 'end_turn',
          usage: {
            inputTokens: 6,
            cachedReadTokens: 0,
            cachedWriteTokens: 3,
            outputTokens: 4,
            thoughtTokens: 6,
            totalTokens: 19,
          },
        },
      });
      continue;
    }
    if (peerName === 'OpenCode' && input === 'child-session') {
      for (const root of ['unbound', sessionId]) {
        for (const status of ['running', 'completed']) {
          send({
            method: 'opencode/session/child_update',
            params: {
              rootSessionId: root,
              parentSessionId: root,
              childSessionId: 'ses_child',
              type: 'status',
              status,
            },
          });
        }
      }
      send({
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
        },
      });
      continue;
    }
    if (input === 'mcp-endpoint') {
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: JSON.stringify(server) },
      });
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (input.includes('HH_TEST_MISSED_REPLY')) {
      const recovery = input.includes('The host started this final recovery turn');
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: recovery ? 'Recovered reply' : 'Internal first result' },
      });
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (input.includes('HH_TEST_PLAN_BACKGROUND')) {
      const receipt = await rpc(server, 'tools/call', {
        name: 'schedules_create',
        arguments: {
          rule: { kind: 'once', at: new Date(Date.now() + 1200).toISOString() },
          timezone: 'UTC',
          instruction: 'HH_TEST_INTERNAL_RESULT',
          sessionPolicy: 'fresh',
        },
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: receipt.content[0].text },
      });
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (input.includes('HH_TEST_INTERNAL_RESULT')) {
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Fixture final result' },
      });
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    const edit = input.match(/HH_TEST_EDIT (\{[^\n]+?\}\})/);
    if (edit) {
      const { tools } = await rpc(server, 'tools/list');
      if (!tools.some((t) => t.name === 'goals_edit')) throw new Error('Missing goals_edit');
      const receipt = await rpc(server, 'tools/call', {
        name: 'goals_edit',
        arguments: JSON.parse(edit[1]),
      });
      await maybeRequestOutput(sessionId, 'Goal update delivered');
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: receipt.content[0].text },
      });
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (['max_tokens', 'refusal', 'max_turn_requests'].includes(input)) {
      send({ id, result: { stopReason: input } });
      continue;
    }
    if (input === 'cancel-after-usage') {
      update(sessionId, { sessionUpdate: 'usage_update', used: 15, size: 4000 });
      send({ id, result: { stopReason: 'cancelled' } });
      continue;
    }
    if (input === 'compact' || input === 'compact-failed') {
      const status = input === 'compact' ? 'completed' : 'failed';
      const compactionId = 'compact-' + id;
      if (peerName === 'OpenCode') {
        update(sessionId, {
          sessionUpdate: 'session_info_update',
          _meta: { 'opencode/compaction': { status, messageId: compactionId } },
        });
      } else if (compaction) {
        update(sessionId, {
          sessionUpdate: 'compaction_update',
          compactionId,
          status: 'in_progress',
        });
        update(sessionId, { sessionUpdate: 'compaction_update', compactionId, status });
      }
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (input === 'partial-disconnect' || input === 'partial-lost-response') {
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Partial reply' },
      });
      if (input === 'partial-disconnect') {
        await new Promise((resolve) => process.stdout.end(resolve));
        process.exit(0);
      }
    }
    if (input === 'lost-response' || input === 'partial-lost-response') {
      send({ id, error: { code: -32603, message: 'Lost response' } });
      continue;
    }
    if (input === 'permission-before-cancel') {
      send({
        id: 'permission-' + sessionId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: { toolCallId: 'first', title: 'Read file' },
          options: [{ optionId: 'one', kind: 'allow_once', name: 'Allow once' }],
        },
      });
      continue;
    }
    if (input === 'disconnect') process.exit(0);
    if (input === 'wait-before-update') continue;
    if (input.includes('inspect-selection')) {
      const payload = JSON.stringify({
        sessionId,
        model: modelBySession.get(sessionId) ?? models[0].value,
        reasoningEffort: effortBySession.get(sessionId) ?? 'high',
      });
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: payload },
      });
      await maybeRequestOutput(sessionId, payload);
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    if (richBlocks.length > 0) {
      const payload = JSON.stringify(
        richBlocks.map((block) =>
          block.type === 'image'
            ? { type: block.type, mimeType: block.mimeType, bytes: block.data.length }
            : {
                type: block.type,
                name: block.name,
                uri: block.uri,
                mimeType: block.mimeType,
              },
        ),
      );
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: payload },
      });
      await maybeRequestOutput(sessionId, payload);
      send({ id, result: { stopReason: 'end_turn' } });
      continue;
    }
    update('other-session', {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'other' },
    });
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: {
        type: 'text',
        text:
          peerName === 'test-acp' && prompt.length > 1
            ? prompt[0].text
            : modelBySession.get(sessionId) === 'fixture-alternate'
              ? 'Fixture alternate response'
              : 'Fixture response',
      },
    });
    if (input === 'ignore-cancel') unresponsive.add(sessionId);
    if (input === 'wait-cancel-error') {
      cancelWithError.add(sessionId);
      continue;
    }
    if (input === 'wait' || input === 'ignore-cancel') continue;
    if (input === 'settle-neighbor') {
      const [stalled] = unresponsive;
      neighborPrompt = id;
      update(stalled, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'late reply' },
      });
      send({
        id: 'late-permission',
        method: 'session/request_permission',
        params: {
          sessionId: stalled,
          toolCall: { toolCallId: 'late-call', title: 'Late request' },
          options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }],
        },
      });
      continue;
    }
    const toolCall = {
      toolCallId: 'file-1',
      title: 'Read file',
      kind: 'read',
      status: 'pending',
    };
    update(sessionId, { sessionUpdate: 'tool_call', ...toolCall });
    send({
      id: sessionId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall,
        options: [
          { optionId: 'one', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'never', kind: 'reject_once', name: 'Reject once' },
          { optionId: 'persistent', kind: 'allow_always', name: 'Always allow' },
        ],
      },
    });
  } else if (method === 'session/cancel') {
    if (unresponsive.has(params.sessionId)) continue;
    const promptId = start.get(params.sessionId);
    if (cancelWithError.delete(params.sessionId))
      send({ id: promptId, error: { code: -32800, message: 'Request cancelled' } });
    else send({ id: promptId, result: { stopReason: 'cancelled' } });
  } else if (!method && typeof id === 'string' && id.startsWith('permission-')) {
    const promptId = start.get(id.slice('permission-'.length));
    send({
      id: promptId,
      result: { stopReason: result?.outcome?.optionId === 'one' ? 'cancelled' : 'refusal' },
    });
  } else if (!method && id === 'late-permission') {
    const [stalled] = unresponsive;
    unresponsive.delete(stalled);
    send({ id: start.get(stalled), error: { code: -32800, message: 'Request cancelled' } });
    send({
      id: neighborPrompt,
      result: { stopReason: result?.outcome?.outcome === 'cancelled' ? 'end_turn' : 'refusal' },
    });
  } else if (!method && result?.outcome) {
    update(id, { sessionUpdate: 'tool_call_update', toolCallId: 'file-1', status: 'completed' });
    update(id, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: ' ' + result.outcome.optionId },
    });
    const text =
      (modelBySession.get(id) === 'fixture-alternate'
        ? 'Fixture alternate response'
        : 'Fixture response') +
      ' ' +
      result.outcome.optionId;
    await maybeRequestOutput(id, text);
    send({ id: start.get(id), result: { stopReason: 'end_turn' } });
  }
}
