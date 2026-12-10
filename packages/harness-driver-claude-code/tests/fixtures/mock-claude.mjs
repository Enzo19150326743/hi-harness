#!/usr/bin/env node
/**
 * Deterministic mock Claude Code CLI speaking bidirectional stream-json stdio
 * for offline driver integration tests.
 */
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);
const env = process.env;

function argValue(flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? 'mock-session-id';
const resumeId = argValue('--resume');
const isFork = argv.includes('--fork-session');
const systemPrompt = argValue('--append-system-prompt') ?? '';
const initialModel = argValue('--model') ?? 'default';
const initialEffort = argValue('--effort') ?? '';
const hasMcp = argv.includes('--mcp-config');

const modeUnauth = env.MOCK_CLAUDE_UNAUTH === '1';
const modeBadResume = env.MOCK_CLAUDE_BAD_RESUME === '1';
const modeAutoFallback = env.MOCK_CLAUDE_NO_AUTO === '1';
const modeHangCancel = env.MOCK_CLAUDE_HANG_CANCEL === '1';
const modeExitOnSetModel = env.MOCK_CLAUDE_EXIT_ON_SET_MODEL === '1';
const modeExitOnSetPermission = env.MOCK_CLAUDE_EXIT_ON_SET_PERMISSION === '1';
const modeHangSetModel = env.MOCK_CLAUDE_HANG_SET_MODEL === '1';
const version = env.MOCK_CLAUDE_VERSION ?? '2.1.337';

let currentModel = initialModel;
let currentPermissionMode = 'default';
let mcpTools = [];
let nextReqId = 1;
const pendingOutgoing = new Map();
let activeTimer = null;
let turnCounter = 0;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function sendControlRequest(request) {
  const requestId = `mock-ctrl-${nextReqId++}`;
  return new Promise((resolve, reject) => {
    pendingOutgoing.set(requestId, { resolve, reject });
    send({
      type: 'control_request',
      request_id: requestId,
      request,
    });
  });
}

if (resumeId && modeBadResume) {
  send({
    type: 'result',
    subtype: 'error_during_execution',
    is_error: true,
    errors: [`No conversation found with session ID: ${resumeId}`],
    stop_reason: null,
  });
  process.stderr.write(`No conversation found with session ID: ${resumeId}\n`);
  process.exit(1);
}

async function initMcp() {
  if (!hasMcp) return;
  await sendControlRequest({
    subtype: 'mcp_message',
    server_name: 'hh',
    message: {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mock', version: '1' },
      },
    },
  });
  await sendControlRequest({
    subtype: 'mcp_message',
    server_name: 'hh',
    message: { jsonrpc: '2.0', method: 'notifications/initialized' },
  });
  const listRes = await sendControlRequest({
    subtype: 'mcp_message',
    server_name: 'hh',
    message: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  });
  mcpTools = listRes?.mcp_response?.result?.tools ?? [];
}

function extractPromptText(content) {
  if (typeof content === 'string') return { text: content, imageCount: 0 };
  if (Array.isArray(content)) {
    const texts = [];
    let imageCount = 0;
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
      if (block?.type === 'image') imageCount++;
    }
    return { text: texts.join('\n'), imageCount };
  }
  return { text: '', imageCount: 0 };
}

async function handleUserTurn(message) {
  turnCounter++;
  const { text, imageCount } = extractPromptText(message?.content);
  send({
    type: 'system',
    subtype: 'init',
    session_id: sessionId,
    permissionMode: currentPermissionMode,
    model: currentModel,
  });

  if (text.includes('TRIGGER_MULTI_SEGMENT')) {
    const preId = `msg_pre_${turnCounter}`;
    const preText = 'Checking files... ';
    send({
      type: 'stream_event',
      event: {
        type: 'message_start',
        message: { id: preId },
      },
    });
    send({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: preText },
      },
    });
    send({
      type: 'assistant',
      message: {
        id: preId,
        content: [
          { type: 'text', text: preText },
          {
            type: 'tool_use',
            id: `toolu_pre_${turnCounter}`,
            name: 'Read',
            input: { file_path: 'README.md' },
          },
        ],
      },
    });
    send({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: `toolu_pre_${turnCounter}`,
            content: 'ok',
            is_error: false,
          },
        ],
      },
    });
  }

  if (text.includes('TRIGGER_CRASH')) {
    process.stderr.write('simulated crash\n');
    process.exit(2);
  }

  if (text.includes('TRIGGER_401')) {
    send({
      type: 'system',
      subtype: 'api_retry',
      attempt: 1,
    });
    send({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      api_error_status: 401,
      result: 'API Error: 401 invalid x-api-key',
      session_id: sessionId,
    });
    return;
  }

  if (text.includes('TRIGGER_429')) {
    send({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      api_error_status: 429,
      errors: ['rate_limit_error: too many requests'],
      session_id: sessionId,
    });
    return;
  }

  if (text.includes('TRIGGER_BUDGET')) {
    send({
      type: 'result',
      subtype: 'error_max_budget_usd',
      is_error: true,
      result: 'Exceeded budget',
      session_id: sessionId,
    });
    return;
  }

  if (text.includes('TRIGGER_SLOW')) {
    const msgId = `msg_slow_${turnCounter}`;
    send({
      type: 'stream_event',
      event: {
        type: 'message_start',
        message: { id: msgId, usage: { input_tokens: 5, output_tokens: 1 } },
      },
    });
    send({
      type: 'stream_event',
      event: {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Working...' },
      },
    });
    activeTimer = setTimeout(() => {
      activeTimer = null;
      send({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Working... done',
        session_id: sessionId,
      });
    }, 30_000);
    return;
  }

  if (text.includes('TRIGGER_COMPACT')) {
    send({ type: 'system', subtype: 'compact_boundary', session_id: sessionId });
  }

  let extra = '';

  const envMatch = /TRIGGER_ENV:([A-Z0-9_]+)/.exec(text);
  if (envMatch) {
    const key = envMatch[1];
    extra += ` env:${key}=${env[key] ?? 'missing'}`;
  }

  if (text.includes('CALL_MCP_TOOL')) {
    const tool = mcpTools[0];
    if (!tool) throw new Error('No MCP tools registered');
    const perm = await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: `mcp__hh__${tool.name}`,
      tool_use_id: 'toolu_mcp_1',
      input: { value: 'hello-mcp' },
    });
    if (perm?.behavior !== 'allow') {
      extra += ` mcp=denied`;
    } else {
      send({
        type: 'assistant',
        message: {
          id: `msg_mcp_${turnCounter}`,
          content: [
            {
              type: 'tool_use',
              id: 'toolu_mcp_1',
              name: `mcp__hh__${tool.name}`,
              input: { value: 'hello-mcp' },
            },
          ],
        },
      });
      const callRes = await sendControlRequest({
        subtype: 'mcp_message',
        server_name: 'hh',
        message: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: tool.name,
            arguments: { value: 'hello-mcp' },
            _meta: { 'claudecode/toolUseId': 'toolu_mcp_1' },
          },
        },
      });
      const contentText = callRes?.mcp_response?.result?.content?.[0]?.text ?? '';
      const isErr = Boolean(callRes?.mcp_response?.result?.isError);
      send({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_mcp_1',
              content: contentText,
              is_error: isErr,
            },
          ],
        },
      });
      extra += ` mcp=${isErr ? 'err:' : ''}${contentText}`;
    }
  }

  if (text.includes('CALL_NATIVE_BASH')) {
    const perm = await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: 'Bash',
      tool_use_id: 'toolu_bash_1',
      input: { command: 'echo test' },
    });
    send({
      type: 'assistant',
      message: {
        id: `msg_bash_${turnCounter}`,
        content: [
          { type: 'tool_use', id: 'toolu_bash_1', name: 'Bash', input: { command: 'echo test' } },
        ],
      },
    });
    const denied = perm?.behavior !== 'allow';
    send({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_bash_1',
            content: denied ? perm?.message || 'denied' : 'bash-ok',
            is_error: denied,
          },
        ],
      },
    });
    extra += ` bash=${denied ? 'denied' : 'allowed'}`;
  }

  if (text.includes('CALL_NATIVE_WRITE')) {
    const perm = await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: 'Write',
      tool_use_id: 'toolu_write_1',
      input: { file_path: '/tmp/a.txt', content: 'hi' },
    });
    extra += ` write=${perm?.behavior === 'allow' ? 'allowed' : 'denied'}`;
  }

  if (
    text.includes('PLAN_SCHEDULED_GOAL') &&
    hasMcp &&
    mcpTools.some((t) => t.name === 'schedules_create')
  ) {
    const schedCallId = `toolu_sched_${turnCounter}`;
    await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: 'mcp__hh__schedules_create',
      tool_use_id: schedCallId,
      input: {
        rule: { kind: 'once', at: new Date(Date.now() + 500).toISOString() },
        timezone: 'UTC',
        instruction: 'ASK_USER SKIP_OUTPUT_TOOL scheduled-goal-check',
        sessionPolicy: 'fresh',
      },
    });
    const schedRes = await sendControlRequest({
      subtype: 'mcp_message',
      server_name: 'hh',
      message: {
        jsonrpc: '2.0',
        id: 200 + turnCounter,
        method: 'tools/call',
        params: {
          name: 'schedules_create',
          arguments: {
            rule: { kind: 'once', at: new Date(Date.now() + 500).toISOString() },
            timezone: 'UTC',
            instruction: 'ASK_USER SKIP_OUTPUT_TOOL scheduled-goal-check',
            sessionPolicy: 'fresh',
          },
          _meta: { 'claudecode/toolUseId': schedCallId },
        },
      },
    });
    const schedText = schedRes?.mcp_response?.result?.content?.[0]?.text ?? '';
    extra += ` scheduled=${schedText ? 'ok' : 'missing'}`;
  }

  if (text.includes('ASK_USER')) {
    const perm = await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: 'AskUserQuestion',
      tool_use_id: 'toolu_ask_1',
      input: {
        questions: [
          {
            question: 'Pick color?',
            header: 'Color',
            options: [
              { label: 'Blue', description: 'Cool' },
              { label: 'Green', description: 'Calm' },
            ],
            multiSelect: false,
          },
        ],
      },
    });
    if (perm?.behavior === 'allow') {
      extra += ` answer=${perm.updatedInput?.answers?.['Pick color?'] ?? ''}`;
    } else {
      extra += ` answer=denied:${perm?.message ?? ''}`;
    }
  }

  const finalText = [
    `model=${currentModel}`,
    initialEffort ? `effort=${initialEffort}` : '',
    `perm=${currentPermissionMode}`,
    systemPrompt ? `sys=${systemPrompt.slice(0, 120)}` : '',
    resumeId ? `resumed=${resumeId}` : '',
    isFork ? `forked=${sessionId}` : '',
    imageCount ? `images=${imageCount}` : '',
    extra.trim(),
  ]
    .filter(Boolean)
    .join(' ');

  const msgId = `msg_final_${turnCounter}`;
  if (
    hasMcp &&
    mcpTools.some((t) => t.name === 'request_output') &&
    !text.includes('SKIP_OUTPUT_TOOL')
  ) {
    const outCallId = `toolu_out_${turnCounter}`;
    await sendControlRequest({
      subtype: 'can_use_tool',
      tool_name: 'mcp__hh__request_output',
      tool_use_id: outCallId,
      input: { reason: 'direct_reply', content: { type: 'text', text: finalText } },
    });
    await sendControlRequest({
      subtype: 'mcp_message',
      server_name: 'hh',
      message: {
        jsonrpc: '2.0',
        id: 100 + turnCounter,
        method: 'tools/call',
        params: {
          name: 'request_output',
          arguments: { reason: 'direct_reply', content: { type: 'text', text: finalText } },
          _meta: { 'claudecode/toolUseId': outCallId },
        },
      },
    });
  }
  send({
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: {
        id: msgId,
        usage: { input_tokens: 10, cache_read_input_tokens: 2, output_tokens: 1 },
      },
    },
  });
  const half = Math.ceil(finalText.length / 2);
  send({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: finalText.slice(0, half) },
    },
  });
  send({
    type: 'stream_event',
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: finalText.slice(half) },
    },
  });
  send({
    type: 'assistant',
    message: {
      id: msgId,
      content: [{ type: 'text', text: finalText }],
    },
  });
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: finalText,
    session_id: sessionId,
    usage: {
      input_tokens: 10,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 1,
      output_tokens: 6,
      output_tokens_details: { thinking_tokens: 2 },
    },
  });
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.type === 'control_response' && msg.response?.request_id) {
    const entry = pendingOutgoing.get(msg.response.request_id);
    if (!entry) return;
    pendingOutgoing.delete(msg.response.request_id);
    if (msg.response.subtype === 'error') entry.reject(new Error(msg.response.error));
    else entry.resolve(msg.response.response);
    return;
  }

  if (msg.type === 'control_request') {
    const req = msg.request ?? {};
    const id = msg.request_id;
    if (req.subtype === 'initialize') {
      void initMcp().then(() => {
        send({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: id,
            response: {
              claude_code_version: version,
              current_permission_mode: currentPermissionMode,
              account: modeUnauth
                ? { tokenSource: 'none', apiProvider: 'firstParty' }
                : { tokenSource: 'oauth', email: 'dev@example.test', apiProvider: 'firstParty' },
              models: [
                {
                  value: 'default',
                  displayName: 'Default (recommended)',
                  description: 'Claude Sonnet',
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'medium', 'high', 'max'],
                },
                {
                  value: 'opus',
                  displayName: 'Claude Opus',
                  description: 'Deep reasoning',
                  supportsEffort: true,
                  supportedEffortLevels: ['low', 'medium', 'high', 'max'],
                },
                {
                  value: 'haiku',
                  displayName: 'Claude Haiku',
                  description: 'Fast responses',
                  supportsEffort: false,
                },
              ],
            },
          },
        });
      });
      return;
    }

    if (req.subtype === 'set_model') {
      if (modeExitOnSetModel) {
        process.stderr.write('exited during set_model\n');
        process.exit(1);
      }
      if (modeHangSetModel) {
        return;
      }
      currentModel = req.model;
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: id, response: { model: currentModel } },
      });
      return;
    }

    if (req.subtype === 'set_permission_mode') {
      if (modeExitOnSetPermission) {
        process.stderr.write('exited during set_permission_mode\n');
        process.exit(1);
      }
      if (req.mode === 'auto' && modeAutoFallback) {
        send({
          type: 'control_response',
          response: {
            subtype: 'error',
            request_id: id,
            error: 'Unsupported permission mode: auto',
            error_code: 'invalid_mode',
          },
        });
        return;
      }
      currentPermissionMode = req.mode;
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: id, response: { mode: currentPermissionMode } },
      });
      return;
    }

    if (req.subtype === 'interrupt') {
      if (modeHangCancel) return;
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      send({
        type: 'control_response',
        response: { subtype: 'success', request_id: id, response: { still_queued: [] } },
      });
      send({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['Interrupted'],
        session_id: sessionId,
      });
      return;
    }

    send({
      type: 'control_response',
      response: { subtype: 'error', request_id: id, error: `Unknown subtype: ${req.subtype}` },
    });
    return;
  }

  if (msg.type === 'user') {
    void handleUserTurn(msg.message).catch((error) => {
      send({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: [error instanceof Error ? error.message : String(error)],
        session_id: sessionId,
      });
    });
  }
});

rl.on('close', () => {
  if (activeTimer) clearTimeout(activeTimer);
  process.exit(0);
});
