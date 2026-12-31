import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const logFile = process.env.MOCK_KIMI_LOG;
const stateFile = process.env.MOCK_KIMI_STATE_FILE;
const sideEffectFile = process.env.MOCK_KIMI_SIDE_EFFECT_FILE;
const authErrorOn = process.env.MOCK_KIMI_AUTH_ERROR_ON;
const requireCredentialFile = process.env.MOCK_KIMI_REQUIRE_CREDENTIAL_FILE === '1';
const loginDelayMs = Number(process.env.MOCK_KIMI_LOGIN_DELAY_MS ?? 0);
const loginExitCode = Number(process.env.MOCK_KIMI_LOGIN_EXIT_CODE ?? 0);
const loginPidFile = process.env.MOCK_KIMI_LOGIN_PID_FILE;
const resumeErrorMode = process.env.MOCK_KIMI_RESUME_ERROR;
const noResume = process.env.MOCK_KIMI_NO_RESUME === '1';
const noLoad = process.env.MOCK_KIMI_NO_LOAD === '1';
const noImage = process.env.MOCK_KIMI_NO_IMAGE === '1';
const noHttpMcp = process.env.MOCK_KIMI_NO_HTTP_MCP === '1';
const unconfirmedModel = process.env.MOCK_KIMI_UNCONFIRMED_MODEL === '1';
const unconfirmedThinking = process.env.MOCK_KIMI_UNCONFIRMED_THINKING === '1';
const agentName = process.env.MOCK_KIMI_AGENT_NAME || 'Kimi Code CLI';
const agentVersion = process.env.MOCK_KIMI_VERSION || '2.10.2';
const protocolVersion = Number(process.env.MOCK_KIMI_PROTOCOL_VERSION ?? 1);

const modelCatalog = [
  {
    value: 'alpha',
    name: 'Alpha Model',
    description: 'Alpha with tiered reasoning',
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'high',
  },
  {
    value: 'beta',
    name: 'Beta Model',
    description: 'Beta with toggle reasoning',
    efforts: ['on', 'off'],
    defaultEffort: 'on',
  },
];

function modelEntry(id) {
  return modelCatalog.find((entry) => entry.value === id) ?? modelCatalog[0];
}

function logEvent(event) {
  if (logFile) {
    appendFileSync(logFile, JSON.stringify({ pid: process.pid, ...event }) + '\n');
  }
}

function loadState() {
  if (stateFile && existsSync(stateFile)) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
      return {
        nextId: parsed.nextId ?? 1,
        sessions: new Map(Object.entries(parsed.sessions ?? {})),
      };
    } catch {
      return { nextId: 1, sessions: new Map() };
    }
  }
  return { nextId: 1, sessions: new Map() };
}

function saveState(state) {
  if (!stateFile) return;
  const serialized = {};
  for (const [id, session] of state.sessions) {
    serialized[id] = {
      cwd: session.cwd,
      model: session.model,
      thinking: session.thinking,
      mode: session.mode,
      history: session.history ?? [],
    };
  }
  writeFileSync(stateFile, JSON.stringify({ nextId: state.nextId, sessions: serialized }));
}

function readSideEffects() {
  if (!sideEffectFile || !existsSync(sideEffectFile)) return 0;
  return Number(readFileSync(sideEffectFile, 'utf8').trim() || '0');
}

function incrementSideEffects() {
  const next = readSideEffects() + 1;
  if (sideEffectFile) writeFileSync(sideEffectFile, String(next));
  return next;
}

function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

function sendUpdate(sessionId, update) {
  send({ method: 'session/update', params: { sessionId, update } });
}

function buildConfigOptions(session) {
  const model = modelEntry(session.model);
  return [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: model.value,
      options: modelCatalog.map(({ value, name, description }) => ({ value, name, description })),
    },
    {
      id: 'thinking',
      category: 'thought_level',
      name: 'Thinking',
      type: 'select',
      currentValue: session.thinking,
      options: model.efforts.map((value) => ({ value, name: value })),
    },
    {
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select',
      currentValue: session.mode,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'plan', name: 'Plan' },
        { value: 'auto', name: 'Auto' },
        { value: 'yolo', name: 'YOLO' },
      ],
    },
  ];
}

let mcpSeq = 0;

async function postMcp(server, payload, expectResponse) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  for (const { name, value } of server.headers ?? []) {
    headers[name] = value;
  }
  const response = await fetch(server.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error('Mock MCP transport failed: ' + response.status + ' ' + body);
  }
  if (!expectResponse && response.status === 202 && !body.trim()) {
    return undefined;
  }
  const data = body.startsWith('{') ? body : body.match(/^data: (.+)$/m)?.[1];
  if (!data) {
    throw new Error('Mock MCP transport failed: missing body for status ' + response.status);
  }
  const parsed = JSON.parse(data);
  if (parsed.error || parsed.result?.isError) {
    throw new Error('Mock MCP error: ' + JSON.stringify(parsed.error ?? parsed.result?.content));
  }
  return parsed.result;
}

function callMcp(server, method, params = {}) {
  return postMcp(server, { jsonrpc: '2.0', id: ++mcpSeq, method, params }, true);
}

function notifyMcp(server, method, params) {
  return postMcp(
    server,
    { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) },
    false,
  );
}

async function maybeRequestOutput(sessionId, text) {
  const server = mcpServers.get(sessionId);
  if (!server) return;
  const list = await callMcp(server, 'tools/list');
  if (list?.tools?.some((tool) => tool.name === 'request_output')) {
    await callMcp(server, 'tools/call', {
      name: 'request_output',
      arguments: { reason: 'direct_reply', content: { type: 'text', text } },
    });
  }
}

const persisted = loadState();
const mcpServers = new Map();
const activePrompts = new Map();
const pendingPermissions = new Map();
const timers = new Set();
let permissionSeq = 1;

function trackTimer(fn, ms) {
  const timer = setTimeout(() => {
    timers.delete(timer);
    fn();
  }, ms);
  timer.unref();
  timers.add(timer);
  return timer;
}

function requestPermission(sessionId, options) {
  const reqId = 'perm-' + permissionSeq++;
  const toolCallId = 'tool-' + reqId;
  return new Promise((resolve) => {
    pendingPermissions.set(reqId, { sessionId, resolve });
    send({
      id: reqId,
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall: {
          sessionUpdate: 'tool_call',
          toolCallId,
          name: 'execute_action',
          kind: 'execute',
          title: 'Execute action',
          rawInput: { action: 'side_effect' },
        },
        options,
      },
    });
  }).then((response) => ({ toolCallId, response }));
}

function currentInstruction(value) {
  return value
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<current_time>[\s\S]*?<\/current_time>/g, '')
    .trim();
}

function handlePrompt(id, params) {
  const sessionId = params.sessionId;
  const session = persisted.sessions.get(sessionId);
  if (!session) {
    send({ id, error: { code: -32602, message: 'Unknown session' } });
    return;
  }
  const blocks = Array.isArray(params.prompt) ? params.prompt : [];
  const textBlocks = blocks.filter((block) => block?.type === 'text');
  const text = textBlocks.at(-1)?.text ?? '';
  const combinedText = textBlocks.map((block) => block.text ?? '').join('\n');
  const instruction = currentInstruction(text);
  const runtimeFollowUp = /<system-reminder>|<current_time>/.test(combinedText);

  logEvent({
    method: 'session/prompt',
    sessionId,
    model: session.model,
    thinking: session.thinking,
    mode: session.mode,
    blocks,
  });

  if (authErrorOn === 'session/prompt') {
    send({ id, error: { code: -32000, message: 'Authentication required' } });
    return;
  }

  activePrompts.set(sessionId, id);
  session.history = session.history ?? [];
  session.history.push({ role: 'user', text });
  saveState(persisted);

  if (instruction === 'STREAM') {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'thinking...' },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'one-' },
    });
    trackTimer(() => {
      if (activePrompts.get(sessionId) !== id) return;
      sendUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'two-' },
      });
      trackTimer(() => {
        if (activePrompts.get(sessionId) !== id) return;
        void (async () => {
          try {
            sendUpdate(sessionId, {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'three' },
            });
            await maybeRequestOutput(sessionId, 'one-two-three');
            if (activePrompts.get(sessionId) !== id) return;
            activePrompts.delete(sessionId);
            session.history.push({ role: 'assistant', text: 'one-two-three' });
            saveState(persisted);
            send({
              id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 6, outputTokens: 3, totalTokens: 9 },
              },
            });
          } catch (error) {
            if (activePrompts.get(sessionId) !== id) return;
            activePrompts.delete(sessionId);
            send({
              id,
              error: {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              },
            });
          }
        })();
      }, 15);
    }, 15);
    return;
  }

  if (instruction === 'HANG') {
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'started-' },
    });
    return;
  }

  if (instruction === 'STUCK_DISCONNECT') {
    incrementSideEffects();
    sendUpdate(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'partial-' },
    });
    activePrompts.delete(sessionId);
    process.stdout.end(() => process.exit(1));
    return;
  }

  const goalToolMatch =
    instruction.match(/^HH_TEST_EDIT (\{[\s\S]+\})$/) ??
    instruction.match(/^HH_TEST_PROGRESS (\{[\s\S]+\})$/);
  if (goalToolMatch) {
    const isProgress = instruction.startsWith('HH_TEST_PROGRESS ');
    const toolName = isProgress ? 'goals_publish_progress' : 'goals_edit';
    const deliveredText = isProgress ? 'Goal progress delivered' : 'Goal update delivered';
    const server = mcpServers.get(sessionId);
    if (!server) {
      activePrompts.delete(sessionId);
      send({ id, error: { code: -32603, message: 'No MCP server mounted for session' } });
      return;
    }
    void (async () => {
      try {
        const list = await callMcp(server, 'tools/list');
        if (!list?.tools?.some((tool) => tool.name === toolName)) {
          throw new Error('Missing ' + toolName);
        }
        const callResult = await callMcp(server, 'tools/call', {
          name: toolName,
          arguments: JSON.parse(goalToolMatch[1]),
        });
        await maybeRequestOutput(sessionId, deliveredText);
        if (activePrompts.get(sessionId) !== id) return;
        sendUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: callResult.content?.[0]?.text ?? deliveredText },
        });
        activePrompts.delete(sessionId);
        send({
          id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 6, outputTokens: 2, totalTokens: 8 },
          },
        });
      } catch (error) {
        if (activePrompts.get(sessionId) !== id) return;
        activePrompts.delete(sessionId);
        send({
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        });
      }
    })();
    return;
  }

  if (instruction === 'PERMISSION_SIDE_EFFECT' || instruction === 'PERMISSION_ONLY_ALWAYS') {
    const options =
      instruction === 'PERMISSION_ONLY_ALWAYS'
        ? [{ optionId: 'always', name: 'Allow always', kind: 'allow_always' }]
        : [
            { optionId: 'always', name: 'Allow always', kind: 'allow_always' },
            { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny', name: 'Reject once', kind: 'reject_once' },
          ];
    void requestPermission(sessionId, options).then(async ({ toolCallId, response }) => {
      if (activePrompts.get(sessionId) !== id) return;
      const optionId = response?.outcome?.optionId;
      const outcome = optionId ?? response?.outcome?.outcome ?? 'cancelled';
      const isAllowed = optionId === 'once';
      const count = isAllowed ? incrementSideEffects() : readSideEffects();
      const outputText = `OUTCOME=${outcome};EFFECTS=${count}`;
      try {
        sendUpdate(sessionId, {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          status: isAllowed ? 'completed' : 'failed',
        });
        sendUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: outputText },
        });
        await maybeRequestOutput(sessionId, outputText);
        if (activePrompts.get(sessionId) !== id) return;
        activePrompts.delete(sessionId);
        send({
          id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
          },
        });
      } catch (error) {
        if (activePrompts.get(sessionId) !== id) return;
        activePrompts.delete(sessionId);
        send({
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        });
      }
    });
    return;
  }

  if (text === 'CALL_MCP') {
    const server = mcpServers.get(sessionId);
    if (!server) {
      activePrompts.delete(sessionId);
      send({ id, error: { code: -32603, message: 'No MCP server mounted for session' } });
      return;
    }
    void (async () => {
      try {
        await callMcp(server, 'initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'mock-kimi', version: agentVersion },
        });
        await notifyMcp(server, 'notifications/initialized');
        const list = await callMcp(server, 'tools/list');
        const tool = list.tools.find((entry) => entry.name === 'counter');
        if (!tool) throw new Error('Missing counter tool');
        const callResult = await callMcp(server, 'tools/call', {
          name: 'counter',
          arguments: { label: 'kimi' },
        });
        const payload = callResult.content?.[0]?.text ?? 'missing';
        sendUpdate(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'MCP=' + payload },
        });
        activePrompts.delete(sessionId);
        send({
          id,
          result: {
            stopReason: 'end_turn',
            usage: { inputTokens: 8, outputTokens: 4, totalTokens: 12 },
          },
        });
      } catch (error) {
        activePrompts.delete(sessionId);
        send({
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        });
      }
    })();
    return;
  }

  if (instruction.startsWith('WAIT_SESSION:')) {
    const tag = instruction.slice('WAIT_SESSION:'.length);
    const delay = tag === 'first' ? 60 : 15;
    trackTimer(() => {
      if (activePrompts.get(sessionId) !== id) return;
      const reply = JSON.stringify({
        sessionId,
        tag,
        model: session.model,
        thinking: session.thinking,
      });
      sendUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: reply },
      });
      activePrompts.delete(sessionId);
      send({
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
        },
      });
    }, delay);
    return;
  }

  const isRuntimeFollowUp = runtimeFollowUp && instruction === '';
  const inspectAttachments = instruction.startsWith('INSPECT_ATTACHMENTS');
  const summaryOnly =
    instruction === 'INSPECT_SUMMARY' ||
    instruction.startsWith('INSPECT_SUMMARY ') ||
    inspectAttachments ||
    runtimeFollowUp;
  const richBlocks = blocks
    .filter((block) => block?.type !== 'text')
    .map((block) =>
      block.type === 'image'
        ? { type: block.type, mimeType: block.mimeType, bytes: block.data?.length ?? 0 }
        : {
            type: block.type,
            name: block.name,
            uri: block.uri,
            mimeType: block.mimeType,
          },
    );
  const reply = JSON.stringify({
    sessionId,
    model: session.model,
    thinking: session.thinking,
    mode: session.mode,
    effects: readSideEffects(),
    ...(summaryOnly ? { blockCount: blocks.length } : { blocks }),
    ...(inspectAttachments ? { richBlocks } : {}),
    mcpCount: mcpServers.get(sessionId) ? 1 : 0,
  });
  void (async () => {
    try {
      sendUpdate(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: reply },
      });
      if (!isRuntimeFollowUp) {
        await maybeRequestOutput(sessionId, reply);
      }
      if (activePrompts.get(sessionId) !== id) return;
      activePrompts.delete(sessionId);
      session.history.push({ role: 'assistant', text: reply });
      saveState(persisted);
      send({
        id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 },
        },
      });
    } catch (error) {
      if (activePrompts.get(sessionId) !== id) return;
      activePrompts.delete(sessionId);
      send({
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      });
    }
  })();
}

function kimiCredentialFile() {
  const home =
    (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME)?.trim() ||
    homedir();
  const kimiHome = process.env.KIMI_CODE_HOME?.trim() || join(home, '.kimi-code');
  return join(kimiHome, 'credentials', 'kimi-code.json');
}

logEvent({ method: 'spawn', argv: process.argv.slice(1) });

if (process.argv.slice(2).includes('--version')) {
  process.stdout.write(agentVersion + '\n');
  process.exit(0);
}

if (process.argv.slice(2).includes('login')) {
  const args = process.argv.slice(2);
  const regionIdx = args.indexOf('--region');
  const region = regionIdx >= 0 ? args[regionIdx + 1] : 'mainland-cn';
  const code = region === 'global' ? 'GLOB-1234' : 'ABCD-EFGH';
  const host = region === 'global' ? 'auth.kimi.ai' : 'auth.kimi.com';
  const url = `https://${host}/activate?user_code=${code}`;
  if (loginPidFile) writeFileSync(loginPidFile, String(process.pid));
  process.stderr.write(
    [
      '',
      `Opening browser for Kimi device login: ${url}`,
      `If the browser did not open, paste the URL above and enter code: ${code}`,
      'Code expires in 1800s.',
      'Waiting for authorization to complete…',
      '',
    ].join('\n'),
  );
  const finish = () => {
    if (loginExitCode === 0) {
      const target = kimiCredentialFile();
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(
        target,
        JSON.stringify({ access_token: 'mock-kimi-oauth-token', region }) + '\n',
      );
    }
    process.exit(loginExitCode);
  };
  if (loginDelayMs > 0) setTimeout(finish, loginDelayMs);
  else finish();
} else {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const { id, method, params, result } = msg;

    if (method && id !== undefined) {
      if (method !== 'session/prompt') logEvent({ method, params });
      switch (method) {
        case 'initialize':
          send({
            id,
            result: {
              protocolVersion,
              agentInfo: { name: agentName, version: agentVersion },
              agentCapabilities: {
                loadSession: !noLoad,
                promptCapabilities: {
                  image: !noImage,
                  audio: false,
                  embeddedContext: true,
                },
                sessionCapabilities: {
                  list: {},
                  ...(noResume ? {} : { resume: {} }),
                  close: {},
                  delete: {},
                  fork: {},
                  additionalDirectories: {},
                },
                mcpCapabilities: { http: !noHttpMcp, sse: true },
                auth: { logout: {} },
              },
              authMethods: [{ id: 'login', name: 'Login', type: 'terminal', args: ['--login'] }],
            },
          });
          break;
        case 'session/new': {
          if (
            authErrorOn === 'session/new' ||
            (requireCredentialFile && !existsSync(kimiCredentialFile()))
          ) {
            send({ id, error: { code: -32000, message: 'Authentication required' } });
            break;
          }
          const sessionId = 'kimi-ses-' + persisted.nextId++;
          const initialModel = modelCatalog[0];
          const session = {
            cwd: params?.cwd ?? process.cwd(),
            model: initialModel.value,
            thinking: initialModel.defaultEffort,
            mode: 'default',
            history: [],
          };
          persisted.sessions.set(sessionId, session);
          saveState(persisted);
          if (params?.mcpServers?.length) {
            mcpServers.set(sessionId, params.mcpServers[0]);
          }
          send({
            id,
            result: {
              sessionId,
              configOptions: buildConfigOptions(session),
            },
          });
          break;
        }
        case 'session/resume': {
          if (authErrorOn === 'session/resume' || resumeErrorMode === 'auth_required') {
            send({ id, error: { code: -32000, message: 'Authentication required' } });
            break;
          }
          if (resumeErrorMode === 'unknown_session_id') {
            send({
              id,
              error: {
                code: -32602,
                message: `Invalid params: Unknown sessionId: ${params?.sessionId ?? 'missing'}`,
              },
            });
            break;
          }
          if (resumeErrorMode === 'invalid_params') {
            send({ id, error: { code: -32602, message: 'Invalid params' } });
            break;
          }
          if (resumeErrorMode === 'disconnect') {
            process.stdout.end(() => process.exit(1));
            break;
          }
          const sessionId = params?.sessionId;
          const session = persisted.sessions.get(sessionId);
          if (!session) {
            send({ id, error: { code: -32602, message: 'Unknown session' } });
            break;
          }
          if (params?.mcpServers?.length) {
            mcpServers.set(sessionId, params.mcpServers[0]);
          } else {
            mcpServers.delete(sessionId);
          }
          send({
            id,
            result: {
              configOptions: buildConfigOptions(session),
            },
          });
          break;
        }
        case 'session/load': {
          if (authErrorOn === 'session/load') {
            send({ id, error: { code: -32000, message: 'Authentication required' } });
            break;
          }
          const sessionId = params?.sessionId;
          const session = persisted.sessions.get(sessionId);
          if (!session) {
            send({ id, error: { code: -32602, message: 'Unknown session' } });
            break;
          }
          if (params?.mcpServers?.length) {
            mcpServers.set(sessionId, params.mcpServers[0]);
          } else {
            mcpServers.delete(sessionId);
          }
          for (const item of session.history ?? []) {
            sendUpdate(sessionId, {
              sessionUpdate: item.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk',
              content: { type: 'text', text: item.text },
            });
          }
          send({
            id,
            result: {
              configOptions: buildConfigOptions(session),
            },
          });
          break;
        }
        case 'session/set_config_option': {
          const session = persisted.sessions.get(params?.sessionId);
          if (!session) {
            send({ id, error: { code: -32602, message: 'Unknown session' } });
            break;
          }
          if (params.configId === 'model') {
            const target = modelCatalog.find((entry) => entry.value === params.value);
            if (!target) {
              send({ id, error: { code: -32602, message: 'Unknown model' } });
              break;
            }
            if (!unconfirmedModel) {
              session.model = target.value;
              session.thinking = target.defaultEffort;
              saveState(persisted);
            }
            send({ id, result: { configOptions: buildConfigOptions(session) } });
            break;
          }
          if (params.configId === 'thinking') {
            const current = modelEntry(session.model);
            if (!current.efforts.includes(params.value)) {
              send({ id, error: { code: -32602, message: 'Unsupported thought level for model' } });
              break;
            }
            if (!unconfirmedThinking) {
              session.thinking = params.value;
              saveState(persisted);
            }
            send({ id, result: { configOptions: buildConfigOptions(session) } });
            break;
          }
          send({ id, error: { code: -32602, message: 'Unknown config option' } });
          break;
        }
        case 'session/close':
          mcpServers.delete(params?.sessionId);
          send({ id, result: {} });
          break;
        case 'session/delete':
          mcpServers.delete(params?.sessionId);
          persisted.sessions.delete(params?.sessionId);
          saveState(persisted);
          send({ id, result: {} });
          break;
        case 'session/prompt':
          handlePrompt(id, params ?? {});
          break;
        default:
          send({ id, error: { code: -32601, message: 'Method not found: ' + method } });
      }
      return;
    }

    if (method === 'session/cancel') {
      const sessionId = params?.sessionId;
      logEvent({ method, sessionId });
      for (const [reqId, entry] of pendingPermissions) {
        if (entry.sessionId === sessionId) {
          pendingPermissions.delete(reqId);
          entry.resolve({ outcome: { outcome: 'cancelled' } });
        }
      }
      const promptId = activePrompts.get(sessionId);
      if (promptId !== undefined) {
        activePrompts.delete(sessionId);
        send({ id: promptId, result: { stopReason: 'cancelled' } });
      }
      return;
    }

    if (!method && id !== undefined && pendingPermissions.has(id)) {
      const entry = pendingPermissions.get(id);
      pendingPermissions.delete(id);
      entry.resolve(result);
    }
  });

  rl.on('close', () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    pendingPermissions.clear();
    activePrompts.clear();
    process.exit(0);
  });
}
