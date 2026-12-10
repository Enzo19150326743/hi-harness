import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const configOnly = process.env.MOCK_ACP_CONFIG_ONLY === '1';
const noHttpMcp = process.env.MOCK_ACP_NO_HTTP_MCP === '1';
const hasProcessPerSession = process.argv.includes('--process-per-session');
let currentModel = 'gemini-4-neon-high';
let currentMode = 'default';
let activePromptId = null;
let activePromptText = '';
let cancelTimer = null;
let permissionId = 1;
const sessions = new Map();

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

const pendingPermissions = new Map();

rl.on('line', async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method && msg.id !== undefined) {
    switch (msg.method) {
      case 'initialize':
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Mock Antigravity ACP', version: '1.5.27' },
            agentCapabilities: {
              loadSession: true,
              mcpCapabilities: { http: !noHttpMcp },
              sessionCapabilities: { resume: {}, close: {} },
              _meta: { antigravity: { systemPrompt: { append: true } } },
            },
          },
        });
        break;
      case 'session/new': {
        const sid = 'mock-session-' + (sessions.size + 1);
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
          systemPrompt: msg.params?._meta?.antigravity?.systemPrompt?.append,
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: sid,
            ...(configOnly
              ? {
                  configOptions: [
                    {
                      id: 'model',
                      category: 'model',
                      currentValue: currentModel,
                      options: [
                        { value: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                        { value: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
                      ],
                    },
                  ],
                }
              : {
                  models: {
                    currentModelId: currentModel,
                    availableModels: [
                      { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                      { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
                    ],
                  },
                }),
            modes: {
              currentModeId: currentMode,
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'auto', name: 'Auto' },
              ],
            },
          },
        });
        break;
      }
      case 'session/resume': {
        const sid = msg.params?.sessionId;
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
          systemPrompt: msg.params?._meta?.antigravity?.systemPrompt?.append,
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: sid,
            models: { currentModelId: currentModel, availableModels: [] },
            modes: { currentModeId: currentMode, availableModes: [] },
          },
        });
        break;
      }
      case 'session/set_model':
        if (configOnly) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: 'Method not found' },
          });
          break;
        }
        currentModel = msg.params?.modelId;
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/set_config_option':
        if (msg.params?.configId === 'model') {
          currentModel = msg.params?.value;
        }
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/set_mode':
        currentMode = msg.params?.modeId;
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/close':
        sessions.delete(msg.params?.sessionId);
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/prompt': {
        const sid = msg.params?.sessionId;
        const text = msg.params?.prompt?.[0]?.text ?? '';
        const session = sessions.get(sid);
        activePromptId = msg.id;
        activePromptText = text;

        if (text === 'STUCK_CANCEL') {
          return;
        }

        if (text === 'HANG') {
          cancelTimer = setTimeout(() => {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              },
            });
            activePromptId = null;
          }, 10_000);
          return;
        }

        if (text === 'CALL_MCP' && session?.mcpServers?.length) {
          const mcp = session.mcpServers[0];
          const headers = { 'content-type': 'application/json' };
          for (const h of mcp.headers ?? []) headers[h.name] = h.value;

          const callRes = await fetch(mcp.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: {
                name: 'echo_tool',
                arguments: { text: 'hello-mcp' },
                _meta: { progressToken: 'call-mcp-1' },
              },
            }),
          }).then((r) => r.json());

          const toolText = callRes.result?.content?.[0]?.text ?? 'missing';
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'MCP=' + toolText },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: 'end_turn',
              usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'STOP_REFUSAL' || text === 'STOP_MAX_TOKENS') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: text === 'STOP_REFUSAL' ? 'refusal' : 'max_tokens',
              usage: { inputTokens: 4, outputTokens: 1, totalTokens: 5 },
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'NEED_PERMISSION_ALWAYS_FIRST' || text === 'NEED_PERMISSION_UNMATCHED') {
          const reqId = 'perm-' + permissionId++;
          const outcome = await new Promise((resolve) => {
            pendingPermissions.set(reqId, resolve);
            send({
              jsonrpc: '2.0',
              id: reqId,
              method: 'session/request_permission',
              params: {
                sessionId: sid,
                toolCall: {
                  sessionUpdate: 'tool_call',
                  toolCallId: 'native-call-' + reqId,
                  name: 'run_command',
                  kind: 'execute',
                  title: 'Run echo',
                  rawInput: { command: 'echo ok' },
                },
                options:
                  text === 'NEED_PERMISSION_ALWAYS_FIRST'
                    ? [
                        { optionId: 'always', name: 'Allow Always', kind: 'allow_always' },
                        { optionId: 'once', name: 'Allow Once', kind: 'allow_once' },
                        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
                      ]
                    : [{ optionId: 'always', name: 'Allow Always', kind: 'allow_always' }],
              },
            });
          });
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: {
                  type: 'text',
                  text:
                    'OUTCOME=' +
                    (outcome?.outcome?.optionId ?? outcome?.outcome?.outcome ?? 'unknown'),
                },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: 'end_turn',
              usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'NEED_PERMISSION') {
          const reqId = 'perm-' + permissionId++;
          const outcome = await new Promise((resolve) => {
            pendingPermissions.set(reqId, resolve);
            send({
              jsonrpc: '2.0',
              id: reqId,
              method: 'session/request_permission',
              params: {
                sessionId: sid,
                toolCall: {
                  sessionUpdate: 'tool_call',
                  toolCallId: 'native-call-1',
                  name: 'run_command',
                  kind: 'execute',
                  title: 'Run echo',
                  rawInput: { command: 'echo ok' },
                },
                options: [
                  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
                ],
              },
            });
          });
          const allowed = outcome?.outcome?.optionId === 'allow';
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: allowed ? 'APPROVED' : 'DENIED' },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: 'end_turn',
              usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
            },
          });
          activePromptId = null;
          return;
        }

        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: {
                type: 'text',
                text: `model=${currentModel} mode=${currentMode} pps=${hasProcessPerSession ? 1 : 0} sys=${session?.systemPrompt ?? ''} msg=${text}`,
              },
            },
          },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 12, outputTokens: 8, thoughtTokens: 3, totalTokens: 20 },
          },
        });
        activePromptId = null;
        break;
      }
      default:
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
    return;
  }

  if (msg.method === 'session/cancel' && activePromptId !== null) {
    if (activePromptText === 'STUCK_CANCEL') {
      return;
    }
    clearTimeout(cancelTimer);
    const id = activePromptId;
    activePromptId = null;
    activePromptText = '';
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    return;
  }

  if (msg.id !== undefined && pendingPermissions.has(msg.id)) {
    const resolve = pendingPermissions.get(msg.id);
    pendingPermissions.delete(msg.id);
    resolve(msg.result);
  }
});
