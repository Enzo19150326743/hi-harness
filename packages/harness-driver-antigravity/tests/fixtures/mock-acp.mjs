import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
const configOnly = process.env.MOCK_ACP_CONFIG_ONLY === '1';
const noHttpMcp = process.env.MOCK_ACP_NO_HTTP_MCP === '1';
const noImage = process.env.MOCK_ACP_NO_IMAGE === '1';
const noAgyMeta = process.env.MOCK_ACP_NO_AGY_META === '1';
const steerMetaFalse = process.env.MOCK_ACP_STEER_META_FALSE === '1';
const rejectSteer = process.env.MOCK_ACP_REJECT_STEER === '1';
const dropOnSteer = process.env.MOCK_ACP_DROP_ON_STEER === '1';
const hangSteer = process.env.MOCK_ACP_HANG_STEER === '1';
const mockVersion = process.env.MOCK_ACP_VERSION || '1.5.27';
const hasProcessPerSession = process.argv.includes('--process-per-session');
let currentModel = 'gemini-4-neon-high';
const arg = (name) =>
  process.argv.includes(name) ? process.argv[process.argv.lastIndexOf(name) + 1] : undefined;
const root = arg('--gemini-dir') ?? join(homedir(), '.gemini');
const app = join(root, 'antigravity-cli');
const settingsPath = join(app, arg('--cli_dir_name') ?? '', 'settings.json');
function checkSettings() {
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  if (!process.env.GEMINI_API_KEY || settings.modelProvider !== 'gemini') return false;
  if (process.env.MOCK_REQUIRE_GEMINI_AUTH === 'probe')
    return !!arg('--gemini-dir') && !!arg('--cli_dir_name');
  const expected = JSON.parse(readFileSync(join(app, 'settings.json'), 'utf8'));
  return (
    !arg('--gemini-dir') &&
    JSON.stringify(settings) === JSON.stringify({ ...expected, modelProvider: 'gemini' })
  );
}
let currentMode = 'default';
let activePromptId = null;
let thirdId;
let activePromptText = '';
let activePromptSessionId = null;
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
    if (
      process.env.MOCK_REQUIRE_GEMINI_AUTH &&
      ['session/new', 'session/resume', 'session/load'].includes(msg.method) &&
      !checkSettings()
    ) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32000,
          message: 'Expected API key authentication in the host session directory',
        },
      });
      return;
    }
    switch (msg.method) {
      case 'authenticate':
        // agy remembers the auth method before validating the key against the catalog.
        if (process.env.MOCK_REQUIRE_GEMINI_AUTH) {
          mkdirSync(join(app, 'cache'), { recursive: true });
          writeFileSync(
            join(app, 'cache', 'acp-auth-state.json'),
            JSON.stringify({ methodId: msg.params?.methodId }),
          );
        }
        if (msg.params?.methodId === 'gemini-api-key' && process.env.GEMINI_API_KEY)
          send({ jsonrpc: '2.0', id: msg.id, result: {} });
        else
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Authentication failed' },
          });
        break;
      case 'initialize':
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Mock Antigravity ACP', version: mockVersion },
            agentCapabilities: {
              loadSession: true,
              mcpCapabilities: { http: !noHttpMcp },
              promptCapabilities: { image: !noImage },
              sessionCapabilities: { resume: {}, close: {} },
              ...(noAgyMeta
                ? {}
                : {
                    _meta: {
                      antigravity: {
                        systemPrompt: { append: true },
                        ...(steerMetaFalse ? { steer: false } : {}),
                      },
                    },
                  }),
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
                { id: 'accept-edits', name: 'Accept edits' },
                ...(process.env.MOCK_ACP_NO_AUTO ? [] : [{ id: 'auto', name: 'Auto' }]),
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
        if (msg.params.modelId === process.env.MOCK_REJECT_MODEL) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Unknown model ID' },
          });
          break;
        }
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
        if (
          (process.env.MOCK_ACP_NO_AUTO && msg.params.modeId === 'auto') ||
          msg.params.modeId === process.env.MOCK_REJECT_MODE
        ) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Mode unavailable' },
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
        if (process.env.MOCK_ACP_PROMPT_LOG) {
          appendFileSync(process.env.MOCK_ACP_PROMPT_LOG, JSON.stringify(blocks) + '\n');
        }
        const text = blocks.find((b) => b?.type === 'text')?.text ?? '';
        const session = sessions.get(sid);

        // Handle mid-turn steering when a prompt is already active on this session.
        if (activePromptId !== null && activePromptSessionId === sid) {
          const complete = (id, stopReason) => send({ jsonrpc: '2.0', id, result: { stopReason } });
          const deny = (id, message) =>
            send({ jsonrpc: '2.0', id, error: { code: -32603, message } });
          const emit = (value) =>
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: value },
                },
              },
            });
          const unsupported =
            "Can't add this prompt to session " + sid + ': steering not supported';
          if (text === 'BATCHED_REJECTION') {
            clearTimeout(cancelTimer);
            const frames = [
              { id: activePromptId, result: { stopReason: 'end_turn' } },
              { id: msg.id, error: { code: -32603, message: unsupported } },
              {
                method: 'session/update',
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '|ORIGINAL_DONE' },
                  },
                },
              },
            ];
            activePromptId = null;
            process.stdout.write(
              frames.map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n').join(''),
            );
            return;
          }
          if (text === 'MALFORMED_ACK') {
            clearTimeout(cancelTimer);
            complete(activePromptId, 'end_turn');
            activePromptId = null;
            send({ jsonrpc: '2.0', id: msg.id, result: null });
            return;
          }
          if (text === 'PROCESSED_WITH_ERROR') {
            clearTimeout(cancelTimer);
            const original = activePromptId;
            emit('|ALREADY_HANDLED');
            deny(msg.id, 'Internal error while saving result');
            setTimeout(() => {
              emit('|ORIGINAL_DONE');
              complete(original, 'end_turn');
              activePromptId = null;
            }, 50);
            return;
          }
          if (text === 'REJECT_AFTER_LIMIT' || text === 'REJECT_AFTER_END') {
            clearTimeout(cancelTimer);
            const frames = [
              {
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '|ORIGINAL_DONE' },
                  },
                },
              },
              {
                jsonrpc: '2.0',
                id: activePromptId,
                result: { stopReason: text === 'REJECT_AFTER_LIMIT' ? 'max_tokens' : 'end_turn' },
              },
              {
                jsonrpc: '2.0',
                method: 'session/update',
                params: { sessionId: sid, update: { sessionUpdate: 'session_info_update' } },
              },
            ];
            process.stdout.write(frames.map((frame) => JSON.stringify(frame) + '\n').join(''));
            activePromptId = null;
            setTimeout(() => deny(msg.id, unsupported), 45);
            return;
          }
          if (text === 'LATE_ACCEPTED') {
            clearTimeout(cancelTimer);
            const original = activePromptId;
            const keepAlive = setInterval(() => emit('.'), 50);
            setTimeout(() => {
              clearInterval(keepAlive);
              complete(original, 'end_turn');
              emit('|LATE_OUTPUT');
              complete(msg.id, 'end_turn');
              activePromptId = null;
            }, 700);
            return;
          }
          if (text === 'SECOND_UNCONFIRMED') {
            clearTimeout(cancelTimer);
            const original = activePromptId;
            const keep = setInterval(() => emit('.'), 50);
            // Reject independently of the third send. A correct driver may queue it locally.
            setTimeout(() => {
              clearInterval(keep);
              deny(msg.id, unsupported);
              setTimeout(() => {
                complete(original, 'end_turn');
                if (activePromptId === original) activePromptId = null;
              }, 25);
              if (thirdId !== undefined) {
                setTimeout(() => {
                  emit('|THIRD_HANDLED');
                  complete(thirdId, 'end_turn');
                  activePromptId = null;
                }, 90);
              }
            }, 900);
            return;
          }
          if (text === 'THIRD_DURING_UNCERTAINTY') {
            thirdId = msg.id;
            activePromptId = thirdId;
            return;
          }

          if (pendingPermissions.size > 0 || activePromptText === 'STEERABLE_QUESTION') {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message:
                  `Can't add this prompt to session ${sid}: ` +
                  'the running prompt is waiting for a permission or question answer; ' +
                  'answer it or send session/cancel, then send this prompt again',
              },
            });
            return;
          }
          if (rejectSteer) {
            send({
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: `Can't add this prompt to session ${sid}: steering not supported`,
              },
            });
            // Let the active prompt finish promptly so tests observe intact P1 completion.
            clearTimeout(cancelTimer);
            const intactId = activePromptId;
            cancelTimer = setTimeout(() => {
              if (activePromptId !== intactId) return;
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '|P1_DONE' },
                  },
                },
              });
              send({
                jsonrpc: '2.0',
                id: intactId,
                result: { stopReason: 'end_turn' },
              });
              activePromptId = null;
              activePromptSessionId = null;
            }, 30);
            return;
          }
          if (dropOnSteer) {
            process.exit(1);
          }
          if (hangSteer) {
            // Keep P1 alive with periodic progress notifications without acknowledging P2,
            // so the driver's steer ack timeout fires without tripping the run's idle timeout.
            const keepAlive = setInterval(() => {
              if (activePromptId === null) {
                clearInterval(keepAlive);
                return;
              }
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '.' },
                  },
                },
              });
            }, 80);
            keepAlive.unref();
            return;
          }

          // Mirror `agy acp 1.5.x`: settle the superseded prompt immediately and hand off
          // the active turn lease to the new prompt request.
          clearTimeout(cancelTimer);
          const supersededId = activePromptId;
          activePromptId = msg.id;
          activePromptText = text;
          send({
            jsonrpc: '2.0',
            id: supersededId,
            result: { stopReason: 'end_turn' },
          });

          if (text.startsWith('STEER_HOLD:')) {
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: '|STEERED:' + text },
                },
              },
            });
            cancelTimer = setTimeout(() => {
              if (activePromptId !== msg.id) return;
              send({
                jsonrpc: '2.0',
                id: msg.id,
                result: { stopReason: 'end_turn' },
              });
              activePromptId = null;
              activePromptSessionId = null;
            }, 10_000);
            return;
          }

          if (text === 'STEER_PERMISSION') {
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
                    toolCallId: 'steer-call-' + reqId,
                    name: 'run_command',
                    kind: 'execute',
                    title: 'Run steered command',
                    rawInput: { command: 'echo steered' },
                  },
                  options: [
                    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                    { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
                  ],
                },
              });
            });
            if (activePromptId !== msg.id) return;
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: {
                    type: 'text',
                    text: '|STEER_PERM:' + (outcome?.outcome?.optionId ?? 'cancelled'),
                  },
                },
              },
            });
            send({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
              },
            });
            activePromptId = null;
            activePromptSessionId = null;
            return;
          }

          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: '|STEERED:' + text },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: text === 'STEER_LIMIT' ? 'max_tokens' : 'end_turn',
              usage: { inputTokens: 6, outputTokens: 4, totalTokens: 10 },
            },
          });
          activePromptId = null;
          activePromptSessionId = null;
          return;
        }

        activePromptId = msg.id;
        activePromptText = text;
        activePromptSessionId = sid;

        if (text === 'STEERABLE' || text === 'STEERABLE_QUESTION') {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'P1_START' },
              },
            },
          });
          cancelTimer = setTimeout(
            () => {
              if (activePromptId !== msg.id) return;
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: '|P1_DONE' },
                  },
                },
              });
              send({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  stopReason: 'end_turn',
                  usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
                },
              });
              activePromptId = null;
              activePromptSessionId = null;
            },
            text === 'STEERABLE_QUESTION' ? 120 : 10_000,
          );
          return;
        }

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
            activePromptSessionId = null;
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
          activePromptSessionId = null;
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
          activePromptSessionId = null;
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
          activePromptSessionId = null;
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
          activePromptSessionId = null;
          return;
        }

        if (text === 'CACHED_USAGE') {
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'usage_update',
                usage: {
                  inputTokens: 10,
                  cachedReadTokens: 150,
                  outputTokens: 4,
                  thoughtTokens: 2,
                  totalTokens: 164,
                },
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
                content: { type: 'text', text: 'CACHED_OK' },
              },
            },
          });
          send({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              stopReason: 'end_turn',
              usage: {
                inputTokens: 55,
                cachedReadTokens: 200,
                outputTokens: 12,
                thoughtTokens: 6,
                totalTokens: 267,
              },
            },
          });
          activePromptId = null;
          activePromptSessionId = null;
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
        activePromptSessionId = null;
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
    activePromptSessionId = null;
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    return;
  }

  if (msg.id !== undefined && pendingPermissions.has(msg.id)) {
    const resolve = pendingPermissions.get(msg.id);
    pendingPermissions.delete(msg.id);
    resolve(msg.result);
  }
});
