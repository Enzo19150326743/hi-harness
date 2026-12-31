import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const authError = process.env.MOCK_TRAE_AUTH_ERROR === '1';
const emptyModels = process.env.MOCK_TRAE_EMPTY_MODELS === '1';
const thoughtCategory = process.env.MOCK_TRAE_THOUGHT_CATEGORY || 'reasoning_effort';
const args = process.argv.slice(2);
const acpServe = args.includes('acp') && args.includes('serve');
if (!args.includes('--acp') && !acpServe) {
  process.stderr.write('expected acp serve or --acp\n');
  process.exit(2);
}
if (acpServe && args.includes('--profile')) {
  process.stderr.write('unexpected --profile after acp serve\n');
  process.exit(2);
}

let currentModel = 'trae-pro';
let currentEffort = 'medium';
let currentMode = 'default';
let activePrompt = null;
let permissionId = 1;
const sessions = new Map();
const pendingPermissions = new Map();

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function effortsFor(model) {
  return model === 'trae-pro' ? ['low', 'medium', 'high', 'max'] : ['low', 'medium', 'high'];
}

function configOptions() {
  const efforts = effortsFor(currentModel);
  if (!efforts.includes(currentEffort)) currentEffort = efforts[0];
  return [
    {
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: currentMode,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
        { value: 'auto', name: 'Auto' },
        { value: 'bypass_permissions', name: 'Bypass Permissions' },
      ],
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
      options: emptyModels
        ? []
        : [
            { value: 'trae-pro', name: 'TRAE Pro' },
            { value: 'trae-lite', name: 'TRAE Lite' },
          ],
    },
    {
      id: 'reasoning_effort',
      name: 'Reasoning effort',
      category: thoughtCategory,
      type: 'select',
      currentValue: currentEffort,
      options: efforts.map((value) => ({ value, name: value })),
    },
  ];
}

function sessionResult(sessionId) {
  return { sessionId, configOptions: configOptions() };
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
            agentInfo: { name: 'traecli-acp', title: 'TRAE CLI', version: '0.226.0' },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, audio: false, embeddedContext: true },
              mcpCapabilities: { http: true, sse: false },
              sessionCapabilities: {
                list: {},
                resume: {},
                close: {},
                fork: {},
                systemPrompt: {},
              },
            },
            authMethods: [
              { id: 'trae-tob-browser', name: 'Sign in with Enterprise SSO' },
              { id: 'trae-tob-pat', name: 'Sign in with Personal Access Token' },
            ],
          },
        });
        break;
      case 'session/new': {
        if (authError) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Authentication required' },
          });
          break;
        }
        const sid = 'mock-trae-session-' + (sessions.size + 1);
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
        });
        send({ jsonrpc: '2.0', id: msg.id, result: sessionResult(sid) });
        break;
      }
      case 'session/load':
      case 'session/resume': {
        if (authError) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Authentication required' },
          });
          break;
        }
        const sid = msg.params?.sessionId;
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
        });
        send({ jsonrpc: '2.0', id: msg.id, result: sessionResult(sid) });
        break;
      }
      case 'session/fork': {
        const sid = 'mock-trae-fork-' + (sessions.size + 1);
        sessions.set(sid, {
          cwd: msg.params?.cwd,
          mcpServers: msg.params?.mcpServers ?? [],
        });
        send({ jsonrpc: '2.0', id: msg.id, result: sessionResult(sid) });
        break;
      }
      case 'session/list':
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessions: [...sessions.keys()].map((sessionId) => ({
              sessionId,
              cwd: sessions.get(sessionId)?.cwd,
              title: 'Mock TRAE session',
              updatedAt: '2026-12-27T00:00:00.000Z',
            })),
          },
        });
        break;
      case 'session/close':
        sessions.delete(msg.params?.sessionId);
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
        break;
      case 'session/set_config_option': {
        const { configId, value } = msg.params ?? {};
        if (configId === 'model') {
          if (!['trae-pro', 'trae-lite'].includes(value)) {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32602, message: 'Invalid model' },
            });
            break;
          }
          currentModel = value;
        } else if (configId === 'reasoning_effort') {
          if (!effortsFor(currentModel).includes(value)) {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32602, message: 'Invalid reasoning effort' },
            });
            break;
          }
          currentEffort = value;
        } else if (configId === 'mode') {
          if (!['default', 'plan', 'auto', 'bypass_permissions'].includes(value)) {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32602, message: 'Invalid mode' },
            });
            break;
          }
          currentMode = value;
        } else {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Unknown config option' },
          });
          break;
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configOptions() } });
        break;
      }
      case 'session/prompt': {
        const sid = msg.params?.sessionId;
        const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
        const combined = blocks.map((block) => block?.text ?? '').join('\n');
        const text = blocks.at(-1)?.text ?? '';
        const images = blocks.filter((block) => block?.type === 'image').length;
        if (!sessions.has(sid)) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Unknown session' },
          });
          break;
        }
        activePrompt = { id: msg.id, sid };
        if (text === 'HANG') {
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
                title: 'run_shell',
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
        const reply = `model=${currentModel} effort=${currentEffort} mode=${currentMode} sys=${combined.includes('SYS_SESSION') ? 'yes' : 'no'} image=${images} echo=${text}`;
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
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          },
        });
        activePrompt = null;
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

  if (msg.method === 'session/cancel' && activePrompt) {
    send({
      jsonrpc: '2.0',
      id: activePrompt.id,
      result: { stopReason: 'cancelled' },
    });
    activePrompt = null;
    return;
  }

  if (msg.id !== undefined && pendingPermissions.has(msg.id)) {
    const { sid, promptMsgId } = pendingPermissions.get(msg.id);
    pendingPermissions.delete(msg.id);
    const outcome = msg.result?.outcome;
    const allowed = outcome?.outcome === 'selected' && outcome?.optionId?.startsWith('allow');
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
    activePrompt = null;
  }
});
