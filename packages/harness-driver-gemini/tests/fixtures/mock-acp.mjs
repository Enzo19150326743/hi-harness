import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const noHttpMcp = process.env.MOCK_ACP_NO_HTTP_MCP === '1';
const noSetModel = process.env.MOCK_ACP_NO_SET_MODEL === '1';
const noModelInfo = process.env.MOCK_ACP_NO_MODEL_INFO === '1';
const authError = process.env.MOCK_ACP_AUTH_ERROR === '1';
const modelFlagIndex = process.argv.indexOf('--model');
let currentModel =
  modelFlagIndex >= 0 && process.argv[modelFlagIndex + 1]
    ? process.argv[modelFlagIndex + 1]
    : 'gemini-2.5-pro';
let currentMode = process.env.MOCK_ACP_INITIAL_MODE || 'default';
let activePromptId = null;
let ignoreCancel = false;
let cancelTimer = null;
let permissionId = 1;
const sessions = new Map();
const pendingPermissions = new Map();

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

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
            agentInfo: { name: 'Mock Gemini CLI ACP', version: '0.73.0' },
            agentCapabilities: {
              loadSession: true,
              mcpCapabilities: { http: !noHttpMcp, sse: !noHttpMcp },
            },
          },
        });
        break;
      case 'session/new': {
        if (authError) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32000,
              message:
                'This client is no longer supported for Gemini Code Assist for individuals. Set GOOGLE_CLOUD_PROJECT or GEMINI_API_KEY.',
            },
          });
          break;
        }
        const sid = 'mock-gemini-session-' + (sessions.size + 1);
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
          systemPrompt: '',
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: sid,
            models: {
              currentModelId: currentModel,
              availableModels: [
                { modelId: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
                { modelId: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
              ],
            },
            ...(noModelInfo && { models: undefined }),
            ...(process.env.MOCK_ACP_MODEL_CONFIG
              ? {
                  configOptions: [{ id: 'model', category: 'model', currentValue: currentModel }],
                }
              : {}),
            modes: {
              currentModeId: currentMode,
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'autoEdit', name: 'Auto Edit' },
                { id: 'yolo', name: 'YOLO' },
              ],
            },
          },
        });
        break;
      }
      case 'session/load': {
        const sid = msg.params?.sessionId;
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
          systemPrompt: '',
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: sid,
            models: { currentModelId: currentModel, availableModels: [] },
            modes: {
              currentModeId: currentMode,
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'autoEdit', name: 'Auto Edit' },
                { id: 'yolo', name: 'YOLO' },
              ],
            },
          },
        });
        break;
      }
      case 'session/set_model':
        if (noSetModel) {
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
        if (process.env.MOCK_ACP_MODEL_CONFIG !== 'supported' || msg.params?.configId !== 'model') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: 'Method not found' },
          });
          break;
        }
        currentModel = msg.params.value;
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/set_mode':
        if (process.env.MOCK_ACP_REJECT_MODE) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: Number(process.env.MOCK_ACP_REJECT_MODE), message: 'Mode unavailable' },
          });
          break;
        }
        currentMode = msg.params?.modeId;
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/close':
        sessions.delete(msg.params?.sessionId);
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/prompt': {
        const sid = msg.params?.sessionId;
        const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
        const combined = blocks.map((b) => b?.text ?? '').join('\n');
        const text = blocks.at(-1)?.text ?? '';
        const session = sessions.get(sid);
        if (session && blocks.length > 1) {
          session.systemPrompt = blocks
            .slice(0, -1)
            .map((b) => b?.text ?? '')
            .join('\n');
        }
        activePromptId = msg.id;
        ignoreCancel = false;

        if (text === 'STUCK_CANCEL') {
          ignoreCancel = true;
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

        if (text === 'LIST_MCP_TOOLS' && session?.mcpServers?.length) {
          const mcp = session.mcpServers[0];
          const headers = { 'content-type': 'application/json' };
          for (const h of mcp.headers ?? []) headers[h.name] = h.value;

          const listRes = await fetch(mcp.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
          });
          const listJson = await listRes.json();

          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: JSON.stringify(listJson?.result?.tools ?? []) },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn' },
          });
          activePromptId = null;
          return;
        }

        if (text === 'TOOL_SCHEMA_400') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: 400,
              message:
                'ref loops are only supported if they include optional or nullable property values, but a ref loop of required fields was found at $defs.__schema0.anyOf.5.additionalProperties',
            },
          });
          activePromptId = null;
          return;
        }

        if (text.startsWith('CHECK_MCP ') && session?.mcpServers?.length) {
          const toolCall = JSON.parse(text.slice('CHECK_MCP '.length));
          const id = 'perm-' + permissionId++;
          pendingPermissions.set(id, { sid, promptMsgId: msg.id, mcp: true });
          send({
            jsonrpc: '2.0',
            id,
            method: 'session/request_permission',
            params: {
              sessionId: sid,
              toolCall: { toolCallId: 'tc-mcp', kind: 'other', ...toolCall },
              options: [
                { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
                { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
              ],
            },
          });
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
              params: { name: 'echo_tool', arguments: { text: 'hello-mcp' } },
            }),
          });
          const callJson = await callRes.json();
          const toolText = callJson?.result?.content?.[0]?.text ?? '';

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
              usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'NEED_PERMISSION') {
          const reqId = 'perm-' + permissionId++;
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tc-1',
                name: 'run_shell',
                status: 'in_progress',
                rawInput: { command: 'echo hi' },
              },
            },
          });
          pendingPermissions.set(reqId, { sid, promptMsgId: msg.id });
          send({
            jsonrpc: '2.0',
            id: reqId,
            method: 'session/request_permission',
            params: {
              sessionId: sid,
              toolCall: {
                toolCallId: 'tc-1',
                kind: 'execute',
                title: 'run_shell',
                rawInput: { command: 'echo hi' },
              },
              options: [
                { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
                { optionId: 'allow-always', kind: 'allow_always', name: 'Allow always' },
                { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
              ],
            },
          });
          return;
        }

        if (text === 'USAGE_META') {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'META_USAGE_OK' },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: 'end_turn',
              _meta: {
                quota: {
                  tokenUsage: {
                    inputTokens: 12,
                    cachedReadTokens: 4,
                    outputTokens: 8,
                    thoughtTokens: 2,
                    totalTokens: 20,
                  },
                },
              },
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'QUOTA_ZERO_429') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: 429,
              message:
                'You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 0, model: gemini-3.1-pro',
            },
          });
          activePromptId = null;
          return;
        }

        if (text === 'RATE_LIMIT_429') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: 429,
              message: 'Too many requests. Rate limit exceeded, please try again shortly.',
            },
          });
          activePromptId = null;
          return;
        }

        const reply = `model=${currentModel} mode=${currentMode} sys=${combined.includes('SYS_SESSION') ? 'yes' : 'no'} echo=${text}`;
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: sid,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: reply },
            },
          },
        });
        if (text === 'TRUNCATED_REPLY') {
          // Keep reading stdin after the final response is cut short.
          process.stdout.end(`{"jsonrpc":"2.0","id":${msg.id},"result":`);
          return;
        }
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          },
        });
        activePromptId = null;
        break;
      }
      default:
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found: ' + msg.method },
        });
    }
    return;
  }

  if (msg.method === 'session/cancel' && activePromptId !== null) {
    if (ignoreCancel) return;
    clearTimeout(cancelTimer);
    send({
      jsonrpc: '2.0',
      id: activePromptId,
      result: { stopReason: 'cancelled' },
    });
    activePromptId = null;
    return;
  }

  if (msg.id !== undefined && pendingPermissions.has(msg.id)) {
    const { sid, promptMsgId, mcp } = pendingPermissions.get(msg.id);
    pendingPermissions.delete(msg.id);
    const outcome = msg.result?.outcome;
    const allowed = outcome?.outcome === 'selected' && outcome?.optionId?.startsWith('allow');
    if (mcp && allowed) {
      rl.emit(
        'line',
        JSON.stringify({
          id: promptMsgId,
          method: 'session/prompt',
          params: { sessionId: sid, prompt: [{ type: 'text', text: 'CALL_MCP' }] },
        }),
      );
      return;
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          name: 'run_shell',
          status: allowed ? 'completed' : 'failed',
          rawOutput: allowed ? 'ok' : 'denied',
        },
      },
    });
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
      id: promptMsgId,
      result: { stopReason: 'end_turn' },
    });
    activePromptId = null;
  }
});
