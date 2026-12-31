import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

assert.equal(process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE, '1');
if (process.argv.includes('--version')) {
  console.log('2.185.0');
  process.exit(0);
}
const args = process.argv.slice(2);
assert.deepEqual(args.slice(-8), [
  '--serve',
  '--host',
  '127.0.0.1',
  '--port',
  '0',
  '--auth',
  'password',
  '--strict-mcp-config',
]);
const directory = args[0];
const scenario = args[1];
if (scenario === 'shell') {
  assert.equal(process.env.HH_SHELL_ONLY, 'prepared');
  assert.equal(process.env.HH_BASE, 'configured');
  assert.equal(process.env.HH_UNRELATED_ACCOUNT, undefined);
}
const password = randomUUID();
const authFile = join(directory, 'signed-in');
let stream, sessionId, mcp, inFlight;
let model = 'fast',
  effort = 'enabled',
  mode = ['unsafe', 'reject-auto', 'ignore-mode'].includes(scenario) ? 'fullAccess' : 'default',
  catalogReady = false;
const offlineModels = [{ id: 'auto' }, { id: 'glm-5.0-turbo' }, { id: 'kimi-k2.5' }];
const pendingCatalogs = [];
if (scenario === 'cold') {
  pendingCatalogs.push({ models: [{ id: 'auto' }] }, { models: offlineModels });
}
if (scenario === 'cold' || scenario === 'login')
  pendingCatalogs.push({ effectiveModelId: 'auto', models: offlineModels });
let staleOptions = scenario === 'flash';
const options = (id, currentValue, values) => ({
  id,
  type: 'select',
  currentValue,
  options: values.map((value) => ({ name: value, value })),
});
function config() {
  if (staleOptions)
    return {
      configOptions: [
        options(
          'model',
          model,
          offlineModels.map((m) => m.id),
        ),
        options('thought_level', effort, ['low', 'high', 'enabled']),
      ],
    };
  return {
    configOptions: [
      options(
        'model',
        model,
        scenario === 'flash'
          ? ['fast', 'hy4.1-flash', 'hy4.1-flash-paid', 'deep']
          : ['fast', 'deep'],
      ),
      options(
        'thought_level',
        effort,
        model === 'deep'
          ? ['low', 'high', 'enabled']
          : model === 'hy4.1-flash'
            ? ['high', 'enabled']
            : ['enabled'],
      ),
    ],
  };
}
function event(response, frame) {
  const json = JSON.stringify({ jsonrpc: '2.0', ...frame });
  response.write('data: ' + json.slice(0, 12));
  response.write(json.slice(12) + '\r\n\r\n');
}
function update(text, response = inFlight?.response) {
  event(response, {
    method: 'session/update',
    params: {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    },
  });
}
async function tool(name, input) {
  const headers = Object.fromEntries(mcp.headers.map((h) => [h.name, h.value]));
  const res = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'tools/call',
      params: { name, arguments: input },
    }),
  });
  assert.ok(res.ok, name + ' HTTP ' + res.status);
  const { result, error } = await res.json();
  assert.ifError(error);
  return result;
}
async function goalTool(name, input) {
  const result = await tool(name, input);
  const text = result.content[0].text;
  assert.ok(!result.isError && text !== 'blocked', name + ' failed: ' + text);
  const receipt = JSON.parse(text);
  assert.ok(!receipt.error, name + ' failed: ' + text);
  return receipt;
}
const server = createServer(async (req, res) => {
  assert.equal(req.headers.authorization, 'Bearer ' + password);
  assert.equal(req.headers['x-codebuddy-request'], '1');
  const json = (data) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data }));
  };
  if (req.url === '/api/v1/acp/connect')
    return json({ connectionId: 'channel', sessionToken: 'session-token' });
  assert.equal(req.headers['acp-connection-id'], 'channel');
  assert.equal(req.headers['acp-session-token'], 'session-token');
  if (req.url === '/api/v1/auth/account/status')
    return json({
      authenticated: !scenario?.startsWith('login') || existsSync(authFile),
      account: { userId: scenario === 'other-account' ? 'other' : 'owner' },
      ...(scenario === 'external' && !existsSync(authFile) && { methodId: 'external' }),
    });
  if (req.url.startsWith('/api/v1/sessions/') && req.url.endsWith('/history')) {
    assert.equal(req.method, 'GET');
    if (scenario === 'no-history' || req.url === '/api/v1/sessions/absent/history') {
      res.writeHead(404);
      res.end();
      return;
    }
    return json({ sessionId: req.url.split('/')[4] });
  }
  if (req.url === '/api/v1/model-variants/lite') {
    if (pendingCatalogs.length) return json(pendingCatalogs.shift());
    catalogReady = true;
    if (scenario === 'partial')
      return json({ effectiveModelId: 'fast', models: [{ id: 'auto' }, { id: 'fast' }] });
    if (scenario === 'flash')
      return json({
        effectiveModelId: 'hy4.1-flash',
        models: [
          { id: 'fast' },
          {
            id: 'hy4.1-flash',
            name: 'Hy4.1 flash',
            disabled: existsSync(join(directory, 'revoke-flash')),
          },
          { id: 'hy4.1-flash-paid', name: 'Hy4.1 flash', disabled: true },
          { id: 'deep' },
        ],
      });
    return json({ models: [{ id: 'fast' }] });
  }
  assert.equal(req.url, '/api/v1/acp');
  if (req.method === 'DELETE') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === 'GET') {
    stream = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': keepalive\n\n');
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const { id, method, params, result } = JSON.parse(body);
  const ack = () => {
    res.writeHead(202);
    res.end();
  };
  if (method) appendFileSync(join(directory, 'methods'), method + '\n');
  if (method === 'session/cancel') {
    ack();
    if (scenario !== 'cancel-timeout') inFlight.finish('cancelled');
    return;
  }
  if (!method) {
    ack();
    assert.equal(id, 'approval');
    const selected = result.outcome.optionId;
    if (inFlight.toolName && selected === 'yes') {
      const result = await tool(inFlight.toolName, {});
      update(result.isError ? 'blocked' : result.content[0].text);
    } else update(selected);
    inFlight.finish();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const reply = (value) => {
    event(res, { id, result: value });
    res.end();
  };
  const lowerEffort = () => {
    effort = 'low';
    event(res, {
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'config_option_update', ...config() } },
    });
  };
  const error = (message, code = -32000) => {
    event(res, { id, error: { code, message } });
    res.end();
  };
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: 1,
        authMethods: [{ id: scenario === 'international' ? 'external' : 'internal' }],
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true },
          mcpCapabilities: { http: true },
        },
      });
    case 'authenticate':
      assert.equal(params.methodId, 'internal');
      event(res, {
        method: '_codebuddy.ai/authUrl',
        params: {
          authUrl:
            {
              'login-unsafe': 'https://example.com/invalid',
              'login-npm': 'https://copilot.tencent.com/login?platform=CLI&state=test',
              'login-redirect': 'https://copilot.tencent.com/redirect?platform=CLI',
            }[scenario] ?? 'https://www.workbuddy.cn/test-login',
        },
      });
      if (scenario === 'login-wait') return;
      writeFileSync(authFile, 'yes');
      return reply({});
    case 'session/new':
    case 'session/load': {
      if (scenario === 'shell') assert.equal(process.env.HH_VALUE, 'session');
      assert.equal(catalogReady, true);
      // A cached online Lite response can be followed by offline ACP options.
      if (staleOptions) {
        catalogReady = false;
        pendingCatalogs.push({ effectiveModelId: 'auto', models: offlineModels });
      }
      if (scenario === 'cold') model = 'auto';
      sessionId = params.sessionId ?? randomUUID();
      mcp = params.mcpServers[0];
      if (
        params.sessionId &&
        scenario === 'retry-load' &&
        !existsSync(join(directory, 'retried'))
      ) {
        writeFileSync(join(directory, 'retried'), params.sessionId);
        return error('temporary load failure');
      }
      if (params.sessionId === 'missing') return error('session missing');
      if (params.sessionId === 'wrong') return reply({ ...config(), sessionId: 'other' });
      if (params.sessionId) update('old transcript', res);
      return reply({
        ...config(),
        ...(params.sessionId ? {} : { sessionId }),
        modes: {
          currentModeId: mode,
          ...(scenario === 'default-only' && { availableModes: [{ id: 'default' }] }),
        },
      });
    }
    case 'session/set_config_option':
      if (params.value === 'deep' && scenario === 'partial') return error('Model unavailable');
      if (params.value === 'deep' && scenario === 'expired-catalog')
        return error('Authentication required');
      if (params.configId === 'model') {
        assert.ok(catalogReady);
        assert.notEqual(params.value, 'hy4.1-flash-paid');
        staleOptions = false;
        model = params.value;
        effort = scenario === 'config-after-reply' && model === 'deep' ? 'high' : 'enabled';
      } else if (params.configId === 'thought_level' && scenario !== 'unconfirmed')
        effort = params.value;
      else if (params.configId !== 'thought_level') return error('unexpected config');
      if (
        (scenario === 'config-after-reply' && params.value === 'deep') ||
        (scenario === 'effort-reverted' && params.value === 'high')
      ) {
        event(res, { id, result: config() });
        // Emit the superseding update in a separate chunk before ending the POST stream.
        setTimeout(() => {
          lowerEffort();
          res.end();
        }, 15);
        return;
      }
      return reply(config());
    case 'session/set_mode':
      if (scenario === 'default-only') return error('unexpected switch');
      if (scenario === 'no-mode-api') return error('unsupported', -32601);
      if (scenario === 'invalid-full') return error('Invalid mode: fullAccess', -32603);
      if (scenario === 'unsafe' || (scenario === 'reject-auto' && params.modeId === 'auto'))
        return error('unsupported mode', -32602);
      if (scenario === 'mode-auth') return error('login required', -32602);
      if (scenario === 'ignore-mode') return reply({});
      mode = params.modeId;
      if (scenario === 'delayed-mode') {
        reply({});
        setTimeout(
          () =>
            event(stream, {
              method: 'session/update',
              params: { sessionId, update: { sessionUpdate: 'mode_update', currentModeId: mode } },
            }),
          40,
        );
        return;
      }
      event(res, {
        method: 'session/update',
        params: {
          sessionId,
          update: { sessionUpdate: 'current_mode_update', currentModeId: mode },
        },
      });
      return reply({});
    case 'session/prompt': {
      assert.equal(params.sessionId, sessionId);
      const input = params.prompt.map((b) => b.text ?? '').join('\n');
      if (scenario === 'login')
        appendFileSync(
          join(directory, 'prompts.jsonl'),
          JSON.stringify({ sessionId, input }) + '\n',
        );
      inFlight = { response: res };
      const finish = (stopReason = 'end_turn') => reply({ stopReason });
      if (input.endsWith('DRIFT')) {
        mode = 'fullAccess';
        event(res, {
          method: 'session/update',
          params: {
            sessionId,
            update: { sessionUpdate: 'current_mode_update', currentModeId: mode },
          },
        });
        return finish();
      }
      if (input.endsWith('CRASH')) process.exit(1);
      if (input.endsWith('DROP')) {
        stream.end();
        return;
      }
      if (input.endsWith('QUOTA')) return error('quota exhausted: private-details');
      if (input.endsWith('EXPIRED')) return error('Authentication required: private-details');
      if (input.endsWith('UNAVAILABLE')) return error('Model unavailable: private-details');
      if (input.endsWith('ENTITLEMENT'))
        return error('Not entitled to this model: private-details');
      if (input.endsWith('THOUGHT')) return error('Unsupported thought_level: private-details');
      if (input.endsWith('WAIT')) {
        inFlight = { response: res, finish };
        update('streaming');
        return;
      }
      if (input.endsWith('PERMISSION') || input.endsWith('HOST')) {
        const toolName = input.endsWith('HOST') ? 'count' : undefined;
        inFlight = { response: res, finish, toolName };
        event(stream, {
          id: 'approval',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: {
              toolCallId: 'call',
              kind: 'execute',
              title: 'Test',
              _meta: { 'codebuddy.ai/toolName': toolName ? 'mcp__hh__count' : 'shell' },
            },
            options: [
              { kind: 'allow_once', optionId: 'yes' },
              { kind: 'reject_once', optionId: 'no' },
            ],
          },
        });
        return;
      }
      const edit = input.match(/HH_TEST_EDIT (\{[^\n]*\})/);
      if (edit) {
        const change = JSON.parse(edit[1]);
        try {
          const renamed = await goalTool('goals_edit', change);
          assert.ok(renamed.revision > change.expectedRevision);
          const published = await goalTool('goals_publish_progress', {
            goalId: change.goalId,
            kind: 'update',
            emoji: '✅',
            summary: 'The local fixture completed its check.',
          });
          assert.equal(published.status, 'created');
          const completed = await goalTool('goals_edit', {
            goalId: change.goalId,
            expectedRevision: renamed.revision,
            patch: { state: 'achieved' },
          });
          assert.equal(completed.state, 'achieved');
        } catch (failure) {
          return error(failure.message);
        }
      }
      const file = params.prompt.find((b) => b.type === 'resource_link');
      update([model, effort, mode].join('/') + (file ? ' ' + file.name : ''));
      if (input.endsWith('LOWER_EFFORT')) lowerEffort();
      return finish();
    }
    default:
      return error('unexpected method ' + method);
  }
});
server.listen(0, '127.0.0.1', () =>
  console.log('http://127.0.0.1:' + server.address().port + '/?password=' + password),
);
