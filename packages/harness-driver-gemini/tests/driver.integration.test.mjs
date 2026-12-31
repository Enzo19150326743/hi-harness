import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHarness } from '@hi-harness/harness-adapter';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createScriptedHarness(overrides = {}) {
  return createHarness('gemini', {
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, '--acp'],
    ...overrides,
  });
}

test('Gemini driver discovers version, models, runs turns with systemPrompt & model selection, and handles MCP tools', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const info = await harness.describe();
  assert.equal(info.name, 'gemini');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '0.73.0');

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'gemini-2.5-pro');
  assert.equal(models[0]?.isDefault, true);

  harness.mount({
    id: 'test-ext',
    version: '1.0.0',
    systemPrompt: 'SYS_EXT',
    tools: [
      {
        name: 'echo_tool',
        description: 'Echo text',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
        },
        execute: async (input) => ({ echoed: input.text }),
      },
    ],
  });

  const session = await harness.createConversation({
    model: { id: 'gemini-2.5-flash' },
    permission: 'auto',
    systemPrompt: 'SYS_SESSION',
  });

  const handle = harness.startRun(session.id, 'HELLO');
  const events = [];
  for await (const event of handle.events()) events.push(event);
  const res1 = await handle.result;
  assert.equal(res1.status, 'completed');
  assert.match(res1.text, /model=gemini-2\.5-flash/);
  assert.match(res1.text, /mode=autoEdit/);
  assert.match(res1.text, /sys=yes/);
  assert.ok(events.some((e) => e.type === 'usage.updated' && e.usage.totalTokens === 15));

  const res2 = await harness.run(session.id, 'CALL_MCP');
  assert.equal(res2.status, 'completed');
  assert.equal(res2.text, 'MCP={"echoed":"hello-mcp"}');

  const metaHandle = harness.startRun(session.id, 'USAGE_META');
  const metaEvents = [];
  for await (const event of metaHandle.events()) metaEvents.push(event);
  const metaRes = await metaHandle.result;
  assert.equal(metaRes.status, 'completed');
  assert.equal(metaRes.text, 'META_USAGE_OK');
  assert.ok(
    metaEvents.some(
      (e) =>
        e.type === 'usage.updated' &&
        e.usage.inputTokens === 12 &&
        e.usage.cachedInputTokens === 4 &&
        e.usage.outputTokens === 8 &&
        e.usage.reasoningOutputTokens === 2 &&
        e.usage.totalTokens === 20,
    ),
  );

  await harness.closeSession(session.id);
});

test('Gemini driver routes ACP permission requests and supports cancellation & load/resume', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  const handle = harness.startRun(session.id, 'NEED_PERMISSION');
  const events = [];
  for await (const event of handle.events()) {
    events.push(event);
    if (event.type === 'approval.requested') {
      await harness.respondApproval(handle.id, event.request.id, 'allow');
    }
  }
  const res = await handle.result;
  assert.equal(res.status, 'completed');
  assert.equal(res.text, 'APPROVED');
  assert.ok(events.some((e) => e.type === 'approval.requested'));
  assert.ok(events.some((e) => e.type === 'tool.completed' && e.name === 'run_shell'));

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await cancelHandle.accepted;
  await harness.interrupt(cancelHandle.id);
  const cancelRes = await cancelHandle.result;
  assert.equal(cancelRes.status, 'cancelled');

  // Re-open with a fresh harness instance via resumeSession (session/load).
  await harness.closeSession(session.id);
  const harness2 = createScriptedHarness();
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, { permission: 'ask' });
  const afterResume = await harness2.run(resumed.id, 'AFTER_RESUME');
  assert.equal(afterResume.status, 'completed');
  assert.match(afterResume.text, /echo=AFTER_RESUME/);

  await harness2.closeSession(resumed.id);
});

test('Gemini reports a lost connection when stdout ends mid-reply before the process exits', async (t) => {
  const harness = createScriptedHarness({ timeoutMs: 5000 });
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const result = await harness.run(session.id, 'TRUNCATED_REPLY');
  assert.equal(result.status, 'unknown');
  assert.equal(result.failureReason, 'runtime_connection_lost');
  assert.match(result.text, /echo=TRUNCATED_REPLY$/);
  assert.ok(result.nativeId);
  assert.equal(harness.getSession(session.id).pendingRunId, result.nativeId);
  await assert.rejects(harness.run(session.id, 'NEXT'), /reconciliation/);
});

test('Gemini driver quarantines session when cancellation times out', async (t) => {
  const harness = createScriptedHarness({ timeoutMs: 250 });
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const receipt = { ...session };
  const handle = harness.startRun(session.id, 'STUCK_CANCEL');
  await handle.accepted;
  await harness.interrupt(handle.id);

  const cancelled = await handle.result;
  assert.equal(cancelled.status, 'cancelled');

  await assert.rejects(() => harness.run(session.id, 'AFTER_TIMEOUT'), /Native session not bound/);

  const harness2 = createScriptedHarness({ timeoutMs: 250 });
  t.after(() => harness2.dispose());
  const recovered = await harness2.resumeSession(receipt);
  const afterRecover = await harness2.run(recovered.id, 'RECOVERED');
  assert.equal(afterRecover.status, 'completed');
  assert.match(afterRecover.text, /echo=RECOVERED/);
});

test('Gemini driver tolerates missing session/set_model when --model is passed on startup', async (t) => {
  for (const noModelInfo of ['', '1']) {
    const harness = createScriptedHarness({
      env: { ...process.env, MOCK_ACP_NO_SET_MODEL: '1', MOCK_ACP_NO_MODEL_INFO: noModelInfo },
    });
    t.after(() => harness.dispose());

    const session = await harness.createConversation({
      model: { id: 'gemini-2.5-flash' },
      permission: 'full',
    });
    const res = await harness.run(session.id, 'HI');
    assert.equal(res.status, 'completed');
    assert.match(res.text, /model=gemini-2\.5-flash/);
    await harness.closeSession(session.id);
  }
});

test('Gemini driver rejects HTTP MCP tools when peer does not advertise http capability', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_NO_HTTP_MCP: '1' },
  });
  t.after(() => harness.dispose());
  harness.mount({
    id: 'test-http-check',
    version: '1.0.0',
    tools: [
      {
        name: 'ping',
        description: 'Ping',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ ok: true }),
      },
    ],
  });

  await assert.rejects(() => harness.createConversation(), /does not advertise HTTP MCP support/);
});

test('Gemini driver returns empty model list instead of throwing when session/new fails authentication', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_AUTH_ERROR: '1' },
  });
  t.after(() => harness.dispose());

  const models = await harness.listModels();
  assert.deepEqual(models, []);
});

test('Gemini keeps partial catalog results and retries before caching', async (t) => {
  const pages = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const page = new URL(url).searchParams.get('pageToken') || 'first';
    pages.push(page);
    if (pages.length === 2) return new Response(null, { status: 503 });
    return Response.json({
      models: [{ name: 'models/gemini-' + page, supportedGenerationMethods: ['generateContent'] }],
      ...(page === 'first' && { nextPageToken: 'second' }),
    });
  });
  const harness = createScriptedHarness({ env: { GEMINI_API_KEY: 'mock-credential' } });
  t.after(() => harness.dispose());
  assert.ok((await harness.listModels()).some((model) => model.id === 'gemini-first'));
  const models = await harness.listModels();
  assert.ok(models.some((model) => model.id === 'gemini-second'));
  assert.deepEqual(await harness.listModels(), models);
  assert.deepEqual(pages, ['first', 'second', 'first', 'second']);
});

test('Gemini driver merges /v1beta/models chat models ahead of legacy models and distinguishes 429 quota exhaustion from rate limits', async (t) => {
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/v1beta/models') && req.headers['x-goog-api-key'] === 'AIza-test') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-4-neon',
              displayName: 'Gemini 4 Neon',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-4-hydrogen',
              displayName: 'Gemini 4 Hydrogen',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-3.8-flash',
              displayName: 'Gemini 3.8 Flash',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-3.5-flash',
              displayName: 'Gemini 3.5 Flash',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-3-flash-preview',
              displayName: 'Gemini 3 Flash Preview',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/gemini-2.5-flash-preview-tts',
              displayName: 'TTS Should Be Filtered',
              supportedGenerationMethods: ['generateContent'],
            },
            {
              name: 'models/lyria-3.5',
              displayName: 'Lyria Should Be Filtered',
              supportedGenerationMethods: ['generateContent'],
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  const harness = createScriptedHarness({
    env: {
      ...process.env,
      GEMINI_API_KEY: 'AIza-test',
      GEMINI_API_BASE_URL: `http://127.0.0.1:${port}`,
    },
  });
  t.after(() => harness.dispose());

  const session = await harness.createConversation({
    model: { id: 'gemini-4-hydrogen' },
  });
  // Verify opening a session first does not poison listModels() cache with only ACP models.
  const models = await harness.listModels();
  assert.deepEqual(
    models.map((m) => ({ id: m.id, name: m.name })),
    [
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash Preview' },
    ],
  );
  assert.equal(models[0]?.isDefault, true);
  assert.ok(!models.some((m) => m.isDefault && m.id !== 'gemini-2.5-pro'));
  const okRun = await harness.run(session.id, 'HI');
  assert.equal(okRun.status, 'completed');
  assert.match(okRun.text, /model=gemini-4-hydrogen/);

  const quotaErr = await harness.run(session.id, 'QUOTA_ZERO_429');
  assert.equal(quotaErr.status, 'failed');
  assert.equal(quotaErr.failureReason, 'model_quota_exhausted');

  const rateErr = await harness.run(session.id, 'RATE_LIMIT_429');
  assert.equal(rateErr.status, 'failed');
  assert.equal(rateErr.failureReason, 'model_rate_limited');

  const schemaErr = await harness.run(session.id, 'TOOL_SCHEMA_400');
  assert.equal(schemaErr.status, 'failed');
  assert.equal(schemaErr.failureReason, 'model_tool_schema_invalid');

  await harness.closeSession(session.id);
});

test('Gemini MCP bridge sanitizes recursive $defs/$ref tool schemas for Gemini Developer API compatibility', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  harness.mount({
    id: 'recursive-schema-ext',
    version: '1.0.0',
    tools: [
      {
        name: 'record_tool',
        description: 'Accept recursive JSON payload',
        inputSchema: {
          $schema: 'http://json-schema.org/draft-07/schema#',
          type: 'object',
          properties: {
            kind: { const: 'update' },
            data: { $ref: '#/$defs/__schema0' },
          },
          required: ['kind', 'data'],
          additionalProperties: false,
          $defs: {
            __schema0: {
              anyOf: [
                { type: 'string' },
                { type: 'number' },
                { type: 'boolean' },
                { type: 'null' },
                { type: 'array', items: { $ref: '#/$defs/__schema0' } },
                { type: 'object', additionalProperties: { $ref: '#/$defs/__schema0' } },
              ],
            },
          },
        },
        execute: async () => ({ ok: true }),
      },
    ],
  });

  const session = await harness.createConversation();
  const res = await harness.run(session.id, 'LIST_MCP_TOOLS');
  assert.equal(res.status, 'completed');
  const serialized = res.text;
  assert.equal(serialized.includes('$defs'), false);
  assert.equal(serialized.includes('$ref'), false);
  assert.equal(serialized.includes('$schema'), false);
  const tools = JSON.parse(serialized);
  assert.equal(tools.length, 1);
  assert.deepEqual(tools[0].inputSchema.properties.kind, { enum: ['update'] });
  assert.equal(tools[0].inputSchema.properties.data.anyOf[5].additionalProperties, true);

  await harness.closeSession(session.id);
});

test('Gemini recognizes only tools mounted for the current HH bridge', async (t) => {
  const h = createScriptedHarness();
  t.after(() => h.dispose());
  let calls = 0;
  h.mount({
    id: 'echo',
    version: '1.0.0',
    tools: [
      {
        name: 'echo_tool',
        description: 'Echo',
        inputSchema: { type: 'object' },
        execute: async () => {
          calls++;
          return { ok: true };
        },
      },
    ],
  });
  const session = await h.createConversation({ permission: 'ask' });
  const metadata = (server_name, tool_name) => ({
    _meta: { 'gemini-cli': { mcp: { server_name, tool_name } } },
  });
  for (const [toolCall, local] of [
    [{ name: 'mcp__hh__echo_tool' }, true],
    [metadata('hh', 'echo_tool'), true],
    [metadata('third', 'echo_tool'), false],
    [metadata('hh', 'missing'), false],
    [{ name: 'mcp__hh__missing' }, false],
    [{ name: 'hh__echo_tool', ...metadata('third', 'echo_tool') }, false],
  ]) {
    const before = calls;
    let approvals = 0;
    const run = h.startRun(session.id, 'CHECK_MCP ' + JSON.stringify(toolCall));
    for await (const event of run.events()) {
      if (event.type === 'approval.requested') {
        approvals++;
        await h.respondApproval(run.id, event.request.id, 'deny');
      }
    }
    const result = await run.result;
    assert.equal(approvals, local ? 0 : 1, JSON.stringify(toolCall));
    assert.equal(calls - before, local ? 1 : 0);
    assert.equal(result.text, local ? 'MCP={"ok":true}' : 'DENIED');
  }
});

for (const config of ['', 'unsupported', 'supported']) {
  test(
    'Gemini confirms live model changes with ' + (config || 'no') + ' config fallback',
    async (t) => {
      const h = createScriptedHarness({
        env: { MOCK_ACP_NO_SET_MODEL: '1', MOCK_ACP_MODEL_CONFIG: config },
      });
      t.after(() => h.dispose());
      const session = await h.createConversation({ model: { id: 'gemini-2.5-flash' } });
      assert.match((await h.run(session.id, 'before')).text, /model=gemini-2.5-flash/);
      const change = () => h.setSessionModel(session.id, { id: 'gemini-2.5-pro' });
      if (config === 'supported') {
        await change();
        assert.match((await h.run(session.id, 'after')).text, /model=gemini-2.5-pro/);
      } else {
        await assert.rejects(change, /model change unsupported/i);
        await assert.rejects(change, /model change unsupported/i);
        assert.equal(h.getSession(session.id).config, session.config);
        assert.match((await h.run(session.id, 'after')).text, /model=gemini-2.5-flash/);
      }
    },
  );
}

test('Gemini cannot accept a more permissive mode after native rejection', async (t) => {
  for (const code of ['-32601', '-32602']) {
    const h = createScriptedHarness({
      env: { MOCK_ACP_INITIAL_MODE: 'yolo', MOCK_ACP_REJECT_MODE: code },
    });
    t.after(() => h.dispose());
    await assert.rejects(h.createConversation({ permission: 'ask' }), /Mode unavailable/);
    assert.equal(h.listSessions().length, 0);
  }
});
