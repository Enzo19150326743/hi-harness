import { execSync } from 'node:child_process';
import { connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  existsSync,
  readdirSync,
  appendFileSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

const diagnostic =
  '\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n';
let resumed = false;
const configOnly = process.env.MOCK_ACP_CONFIG_ONLY === '1';
const noHttpMcp = process.env.MOCK_ACP_NO_HTTP_MCP === '1';
const noImage =
  process.env.MOCK_ACP_NO_IMAGE === '1' ||
  (process.env.MOCK_ACP_NO_IMAGE === 'after-prompt' && existsSync(process.env.MOCK_ACP_PROMPT_LOG));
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
const recoveryLog = arg('--recovery-log');
const fault = recoveryLog ? 'persistent' : process.env.MOCK_MODEL_FAULT;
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
    if (
      (msg.method === 'session/set_model' || msg.method === 'session/set_config_option') &&
      fault?.startsWith('stale') &&
      (!configOnly || msg.method === 'session/set_config_option') &&
      (!resumed || fault === 'stale-always')
    ) {
      const model = msg.params.modelId ?? msg.params.value;
      appendFileSync(
        process.env.MOCK_ACP_PROMPT_LOG,
        JSON.stringify({ model, pid: process.pid }) + '\n',
      );
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: {
          code: -32602,
          message: 'Unknown model ID: ' + (process.env.MOCK_REPORTED_MODEL ?? model),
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
        if (process.argv.includes('--signed-out')) {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32000, message: 'Authentication required' },
          });
          break;
        }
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
            ...(fault === 'empty'
              ? {}
              : configOnly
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
        resumed = true;
        if (recoveryLog) appendFileSync(recoveryLog + '.resumes', msg.params.sessionId + '\n');
        if (recoveryLog && readFileSync(recoveryLog + '.state', 'utf8') === 'down') {
          send({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Resume unavailable' },
          });
          break;
        }
        if (fault?.startsWith('stale'))
          appendFileSync(
            process.env.MOCK_ACP_PROMPT_LOG,
            JSON.stringify({ resume: msg.params.sessionId, pid: process.pid }) + '\n',
          );
        if (fault === 'once') currentModel = 'different-default';
        if (fault === 'disconnect') process.exit(1);
        if (fault === 'cancel') {
          appendFileSync(process.env.MOCK_ACP_PROMPT_LOG, '"resuming"\n');
          break;
        }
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
            ...(configOnly
              ? { configOptions: [{ id: 'model', category: 'model', currentValue: currentModel }] }
              : { models: { currentModelId: currentModel, availableModels: [] } }),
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
        const networkFrame =
          '\n⚠ There was a network issue connecting to the server, please try again.\n';

        const sid = msg.params?.sessionId;
        const blocks = Array.isArray(msg.params?.prompt) ? msg.params.prompt : [];
        if (process.env.MOCK_ACP_PROMPT_LOG) {
          const entry = fault === 'once' ? { pid: process.pid, sid, blocks } : blocks;
          appendFileSync(process.env.MOCK_ACP_PROMPT_LOG, JSON.stringify(entry) + '\n');
        }
        const text = blocks.find((b) => b?.type === 'text')?.text ?? '';
        const session = sessions.get(sid);
        const message = recoveryLog
          ? blocks
              .flatMap((b) => b.text?.split('\n') ?? [])
              .findLast((line) => line.startsWith('recovery:'))
              ?.slice('recovery:'.length)
          : text;
        if (recoveryLog)
          appendFileSync(
            recoveryLog,
            JSON.stringify({ sid, text: message, pid: process.pid }) + '\n',
          );
        if (arg('--activity-log'))
          writeFileSync(
            arg('--activity-log'),
            JSON.stringify({
              cwd: session.cwd,
              observer: Boolean(process.env.HH_AGY_ACTIVITY_PIPE),
            }),
          );

        if (
          fault &&
          message === 'Hello' &&
          fault !== 'empty' &&
          !(
            resumed &&
            ['once', 'rpc', 'short', 'crlf', 'bare', 'bare-lf', 'bare-crlf'].includes(fault)
          )
        ) {
          const update = (update) =>
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update } });
          const emit = (text) =>
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
          update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
          if (fault === 'once') {
            update({ sessionUpdate: 'current_mode_update', currentModeId: currentMode });
            update({ sessionUpdate: 'config_option_update', configOptions: [] });
            update({ sessionUpdate: 'usage_update', used: 0, size: 100 });
          }
          if (fault === 'rpc') {
            send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: diagnostic } });
            break;
          }
          if (fault === 'tool' || fault === 'network-tool')
            update({ sessionUpdate: 'tool_call', toolCallId: 'example', status: 'completed' });
          const frame =
            {
              network: networkFrame,
              'network-tool': networkFrame,
              'network-quote': networkFrame,
              bare: diagnostic.slice(3, -1),
              'bare-lf': diagnostic.slice(3),
              'bare-crlf': diagnostic.slice(3).replace('\n', '\r\n'),
              short: diagnostic.slice(1, diagnostic.indexOf(';')),
              crlf: diagnostic.replaceAll('\n', '\r\n'),
            }[fault] ?? diagnostic;
          emit(frame.slice(0, 2));
          emit(frame.slice(2, 24));
          emit(frame.slice(24, -1));
          emit(frame.slice(-1));
          if (fault === 'quote' || fault === 'network-quote') {
            emit('\n — this is the error you asked about.');
            emit(' More details.');
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          break;
        }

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
          if (['STEER_AFTER_NETWORK', 'STEER_NETWORK', 'STEER_MODEL_ERROR'].includes(text)) {
            const chunk = (text) => ({
              method: 'session/update',
              params: {
                sessionId: sid,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
              },
            });
            const originalFailed = text === 'STEER_AFTER_NETWORK';
            const steerError = text === 'STEER_MODEL_ERROR' ? diagnostic : networkFrame;
            const frames = [
              chunk(originalFailed ? networkFrame : 'Original answer'),
              { id: activePromptId, result: { stopReason: 'end_turn' } },
              chunk(originalFailed ? 'Follow-up answer' : steerError),
              { id: msg.id, result: { stopReason: 'end_turn' } },
            ];
            activePromptId = null;
            process.stdout.write(
              frames.map((frame) => JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n').join(''),
            );
            return;
          }
          if (text === 'STEER_AFTER_MODEL_TEXT') {
            emit(diagnostic);
            complete(activePromptId, 'end_turn');
            emit('Follow-up answer');
            complete(msg.id, 'end_turn');
            activePromptId = null;
            return;
          }
          if (text === 'STEER_AFTER_MODEL_FAILURE') {
            clearTimeout(cancelTimer);
            deny(activePromptId, diagnostic);
            complete(msg.id, 'end_turn');
            activePromptId = null;
            return;
          }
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

        if (text === 'CHILD_ACTIVITY' || text === 'INVALID_ACTIVITY') {
          const root = join(session.cwd, '.agents', 'plugins');
          const name = readdirSync(root).find((entry) => entry.startsWith('hh-agy-activity-'));
          const hooks = JSON.parse(readFileSync(join(root, name, 'hooks.json'), 'utf8'))[name];
          // Like agy, leave the parent ACP stream silent until the child finishes.
          for (const event of ['PreInvocation', 'Stop']) {
            await sleep(600);
            if (text === 'INVALID_ACTIVITY') {
              const valid = { root: sid, child: 'child', event };
              for (const frame of [
                '{',
                JSON.stringify({ ...valid, root: 'other' }),
                JSON.stringify({ ...valid, child: sid }),
                JSON.stringify({ ...valid, event: 'SessionStart' }),
                JSON.stringify({ ...valid, child: 'x'.repeat(512) }),
              ])
                connect(process.env.HH_AGY_ACTIVITY_PIPE)
                  .on('error', () => {})
                  .end(frame);
              continue;
            }
            const output = execSync(hooks[event][0].command, {
              cwd: join(root, name),
              input: JSON.stringify({
                rootConversationId: sid,
                conversationId: 'child',
                hookEventName: event,
              }),
              timeout: 2000,
            });
            if (output.length) throw new Error('Unexpected hook response');
          }
          await sleep(600);
          if (fault === 'child-model' && !resumed) {
            send({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: sid,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: diagnostic },
                },
              },
            });
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
          activePromptId = null;
          activePromptSessionId = null;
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
                content: { type: 'text', text: fault === 'mcp' ? diagnostic : 'MCP=' + toolText },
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
                text:
                  recoveryLog || arg('--activity-log')
                    ? 'OK'
                    : `model=${currentModel} mode=${currentMode} pps=${hasProcessPerSession ? 1 : 0} sys=${session?.systemPrompt ?? ''} msg=${text}`,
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
