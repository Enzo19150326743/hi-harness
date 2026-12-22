import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ActionUnavailableError,
  createHarness,
  RunNotActiveError,
} from '@hi-harness/harness-adapter';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createScriptedHarness(overrides = {}) {
  // Pass mock script path as the first argument to node, avoiding injecting `acp` before the script.
  return createHarness('antigravity', {
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture, 'acp'],
    ...overrides,
  });
}

async function waitForEvent(handle, predicate) {
  for await (const event of handle.events()) {
    if (predicate(event)) return event;
  }
  throw new Error('Expected run event before stream ended');
}

test('Antigravity driver discovers version, models, runs turns with systemPrompt & model selection, and handles MCP tools', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const info = await harness.describe();
  assert.equal(info.name, 'antigravity');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '1.5.27');
  assert.equal(info.capabilities.resourceLinks, true);
  assert.equal(info.capabilities.imageInput, true);
  assert.equal(info.capabilities.steer, true);
  assert.equal(info.capabilities.currentRunSteer, true);

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'gemini-4-neon-high');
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
    model: { id: 'claude-opus-5-5-high' },
    permission: 'full',
    systemPrompt: 'SYS_SESSION',
  });

  const res1 = await harness.run(session.id, 'HELLO');
  assert.equal(res1.status, 'completed');
  assert.match(res1.text, /model=claude-opus-5-5-high/);
  assert.match(res1.text, /mode=auto/);
  assert.match(res1.text, /pps=1/);
  assert.match(res1.text, /SYS_EXT/);
  assert.match(res1.text, /SYS_SESSION/);

  const res2 = await harness.run(session.id, 'CALL_MCP');
  assert.equal(res2.status, 'completed');
  assert.equal(res2.text, 'MCP={"echoed":"hello-mcp"}');

  await harness.closeSession(session.id);
});

test('Antigravity accepts edits but still asks about commands, and Full works without native Auto', async (t) => {
  const harness = createScriptedHarness({ env: { MOCK_ACP_NO_AUTO: '1' } });
  t.after(() => harness.dispose());
  const edits = await harness.createConversation({ permission: 'auto' });
  assert.match((await harness.run(edits.id, 'HELLO')).text, /mode=accept-edits/);
  const command = harness.startRun(edits.id, 'NEED_PERMISSION');
  const request = await waitForEvent(command, (e) => e.type === 'approval.requested');
  await harness.respondApproval(command.id, request.request.id, 'deny');
  assert.equal((await command.result).text, 'DENIED');
  await harness.closeSession(edits.id);
  const full = await harness.createConversation({ permission: 'full' });
  assert.equal((await harness.run(full.id, 'NEED_PERMISSION')).text, 'APPROVED');
  await harness.closeSession(full.id);
  const resumed = await harness.resumeSession(full, { permission: 'full' });
  assert.equal((await harness.run(resumed.id, 'NEED_PERMISSION')).text, 'APPROVED');
  await harness.closeSession(resumed.id);
  const unsupported = createScriptedHarness({ env: { MOCK_REJECT_MODE: 'accept-edits' } });
  t.after(() => unsupported.dispose());
  await assert.rejects(unsupported.createConversation({ permission: 'auto' }), /Mode unavailable/);
});

test('Antigravity authenticates new and resumed sessions in the host directory with a managed key', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hh-agy-key-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const app = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(join(app, 'cache'), { recursive: true });
  const state = join(app, 'cache', 'acp-auth-state.json');
  const login = JSON.stringify({ methodId: 'oauth-personal' });
  writeFileSync(state, login);
  const settings = JSON.stringify({
    modelProvider: 'google',
    permissions: { deny: ['command(*)'], ask: ['write_file(*)'] },
    sandbox: { enabled: true },
  });
  writeFileSync(join(app, 'settings.json'), settings);
  const harness = createScriptedHarness({
    useGeminiApiKey: true,
    env: {
      HOME: home,
      USERPROFILE: home,
      GEMINI_API_KEY: 'mock-credential',
      MOCK_REQUIRE_GEMINI_AUTH: '1',
    },
  });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  await harness.closeSession(session.id);
  const resumed = await harness.resumeSession(session);
  assert.equal((await harness.run(resumed.id, 'HELLO')).status, 'completed');
  await harness.closeSession(resumed.id);
  assert.equal(readFileSync(state, 'utf8'), login);
  assert.equal(readFileSync(join(app, 'settings.json'), 'utf8'), settings);
  assert.deepEqual(readdirSync(app).sort(), ['cache', 'settings.json']);
  writeFileSync(join(app, 'settings.json'), '{');
  // The capability probe must fail closed if the host's rules cannot be read.
  await assert.rejects(harness.createConversation(), ActionUnavailableError);
  assert.equal(readFileSync(join(app, 'settings.json'), 'utf8'), '{');
  assert.deepEqual(readdirSync(app).sort(), ['cache', 'settings.json']);
});

test('Antigravity reclaims settings after an interrupted Runtime without disturbing live sessions', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'hh-agy-recovery-'));
  const app = join(home, '.gemini', 'antigravity-cli');
  const env = { HOME: home, USERPROFILE: home, GEMINI_API_KEY: 'mock-credential' };
  const harness = createScriptedHarness({ useGeminiApiKey: true, env });
  const next = createScriptedHarness({ useGeminiApiKey: true, env });
  t.after(async () => {
    await Promise.all([harness.dispose(), next.dispose()]);
    rmSync(home, { recursive: true, force: true });
  });
  const live = await harness.createConversation();
  const userDir = join(app, 'hh-agy-manual');
  mkdirSync(userDir);
  const before = readdirSync(app).sort();

  // Leave a real session directory behind without running the Runtime's dispose hooks.
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {createHarness} from '@hi-harness/harness-adapter';
    const h = createHarness('antigravity', {
      command:process.execPath,commandArgs:[process.argv[1],'acp'],
      cwd:process.env.HOME,useGeminiApiKey:true,
    });
    await h.createConversation();
    process.exit(0);
  `,
      fixture,
    ],
    { cwd: dirname(fixture), env: { ...process.env, ...env }, timeout: 10000 },
  );
  assert.ok(readdirSync(app).length > before.length);
  assert.equal((await next.describe()).availability, 'ready');
  assert.deepEqual(readdirSync(app).sort(), before);
  assert.equal((await harness.run(live.id, 'HELLO')).status, 'completed');
});

test('Antigravity never sends a key to a base URL configured only for Gemini CLI', async (t) => {
  const origins = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    origins.push([new URL(url).origin, headers['x-goog-api-key']]);
    return Response.json({
      models: [{ name: 'models/gemini-pro', supportedGenerationMethods: ['generateContent'] }],
    });
  });
  const harness = createScriptedHarness({
    requireAuthenticatedCatalog: true,
    env: {
      GEMINI_API_KEY: 'mock-credential',
      GEMINI_API_BASE_URL: 'https://gemini-cli-only.invalid',
      GOOGLE_GEMINI_BASE_URL: undefined,
    },
  });
  t.after(() => harness.dispose());
  assert.equal((await harness.listModels())[0]?.id, 'gemini-pro');
  assert.deepEqual(origins, [['https://generativelanguage.googleapis.com', 'mock-credential']]);
});

test('Antigravity only offers extra API models accepted by the discovery session', async (t) => {
  const keys = [];
  const server = createServer((req, res) => {
    keys.push(req.headers['x-goog-api-key']);
    if (!req.url.startsWith('/v1beta/models?') || keys.length === 1)
      return res.writeHead(503).end();
    const secondPage =
      new URL(req.url, 'http://localhost').searchParams.get('pageToken') === 'page 2';
    if (secondPage && keys.length === 3) return res.writeHead(503).end();
    const ids = secondPage
      ? ['gemini-verified', 'gemini-refused', 'gemini-tts', 'imagen']
      : ['gemini-4-neon', 'gemini-4-neon-high', 'gemini-page-one'];
    const models = ids.map((id) => ({
      name: 'models/' + id,
      displayName: 'API ' + id,
      description: 'Description ' + id,
      supportedGenerationMethods: ['generateContent'],
    }));
    models.push({ name: 'models/gemini-nonchat', supportedGenerationMethods: ['embedContent'] });
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ models, ...(!secondPage && { nextPageToken: 'page 2' }) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const harness = createScriptedHarness({
    env: {
      MOCK_REJECT_MODEL: 'gemini-refused',
      GEMINI_API_KEY: 'mock-credential',
      GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    },
  });
  t.after(() => harness.dispose());
  const chat = await harness.createConversation();
  const native = await harness.listModels();
  assert.equal(native.length, 2);
  const partial = await harness.listModels();
  assert.deepEqual(
    partial.map((x) => x.id),
    [...native.map((x) => x.id), 'gemini-page-one'],
  );
  const models = await harness.listModels();
  assert.deepEqual(
    models.map((x) => x.id),
    [...partial.map((x) => x.id), 'gemini-verified'],
  );
  assert.equal(models[0].name, native[0].name);
  assert.equal(models[0].description, 'Description gemini-4-neon-high');
  assert.deepEqual(await harness.listModels(), models);
  assert.deepEqual(keys, Array(5).fill('mock-credential'));
  assert.match((await harness.run(chat.id, 'unchanged')).text, /model=gemini-4-neon-high/);
  await harness.setSessionModel(chat.id, { id: 'gemini-verified' });
  assert.match((await harness.run(chat.id, 'updated')).text, /model=gemini-verified/);
});

test('Antigravity driver routes ACP permission requests and supports cancellation & resume', async (t) => {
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

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await cancelHandle.accepted;
  await harness.interrupt(cancelHandle.id);
  const cancelled = await cancelHandle.result;
  assert.equal(cancelled.status, 'cancelled');

  // Re-open with a fresh harness instance via resumeSession
  await harness.closeSession(session.id);
  const harness2 = createScriptedHarness();
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, { permission: 'ask' });
  const afterResume = await harness2.run(resumed.id, 'AFTER_RESUME');
  assert.equal(afterResume.status, 'completed');
  assert.match(afterResume.text, /msg=AFTER_RESUME/);
});

test('Antigravity driver quarantines session when cancellation times out', async (t) => {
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
  assert.match(afterRecover.text, /msg=RECOVERED/);
});

test('Antigravity driver discovers models and switches via configOptions fallback', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_CONFIG_ONLY: '1' },
  });
  t.after(() => harness.dispose());

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'gemini-4-neon-high');
  assert.equal(models[0]?.isDefault, true);

  const session = await harness.createConversation({
    model: { id: 'claude-opus-5-5-high' },
  });
  const res = await harness.run(session.id, 'HELLO');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /model=claude-opus-5-5-high/);

  await harness.closeSession(session.id);
});

test('Antigravity driver rejects HTTP MCP tools when peer does not advertise http capability', async (t) => {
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

test('Antigravity driver strictly maps allow_once, denial, unmatched approval cancellation, and stopReason failures', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  const allowHandle = harness.startRun(session.id, 'NEED_PERMISSION_ALWAYS_FIRST');
  for await (const event of allowHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(allowHandle.id, event.request.id, 'allow');
    }
  }
  const allowRes = await allowHandle.result;
  assert.equal(allowRes.status, 'completed');
  assert.equal(allowRes.text, 'OUTCOME=once');

  const denyHandle = harness.startRun(session.id, 'NEED_PERMISSION_ALWAYS_FIRST');
  for await (const event of denyHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(denyHandle.id, event.request.id, 'deny');
    }
  }
  const denyRes = await denyHandle.result;
  assert.equal(denyRes.status, 'completed');
  assert.equal(denyRes.text, 'OUTCOME=deny');

  const unmatchedHandle = harness.startRun(session.id, 'NEED_PERMISSION_UNMATCHED');
  for await (const event of unmatchedHandle.events()) {
    if (event.type === 'approval.requested') {
      await harness.respondApproval(unmatchedHandle.id, event.request.id, 'allow');
    }
  }
  const unmatchedRes = await unmatchedHandle.result;
  assert.equal(unmatchedRes.status, 'completed');
  assert.equal(unmatchedRes.text, 'OUTCOME=cancelled');

  const refusal = await harness.run(session.id, 'STOP_REFUSAL');
  assert.equal(refusal.status, 'failed');
  assert.equal(refusal.failureReason, 'model_request_rejected');

  const maxTokens = await harness.run(session.id, 'STOP_MAX_TOKENS');
  assert.equal(maxTokens.status, 'failed');
  assert.equal(maxTokens.failureReason, 'model_context_exceeded');

  await harness.closeSession(session.id);
});

test('Antigravity driver applies setSystemPrompt across turns while preserving native session ID', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ systemPrompt: 'SYS_A' });
  const first = await harness.run(session.id, 'TURN_1');
  assert.equal(first.status, 'completed');
  assert.match(first.text, /sys=SYS_A/);

  const updated = await harness.setSessionSystemPrompt(session.id, 'SYS_B');
  assert.equal(updated.nativeId, session.nativeId);

  const second = await harness.run(session.id, 'TURN_2');
  assert.equal(second.status, 'completed');
  assert.match(second.text, /sys=SYS_B/);
  assert.doesNotMatch(second.text, /SYS_A/);

  await harness.closeSession(session.id);
});

function recordPrompts(t) {
  const dir = mkdtempSync(join(tmpdir(), 'antigravity-prompts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'prompts.jsonl');
  return {
    env: { ...process.env, MOCK_ACP_PROMPT_LOG: file },
    read: () =>
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
}

test('Antigravity driver forwards resource_link and image prompt blocks and gates images on promptCapabilities', async (t) => {
  const prompts = recordPrompts(t);
  const withImages = createScriptedHarness({ env: prompts.env });
  t.after(() => withImages.dispose());

  // Calling listModels before describe should still preserve advertised promptCapabilities.
  await withImages.listModels();
  const readyInfo = await withImages.describe();
  assert.equal(readyInfo.capabilities.resourceLinks, true);
  assert.equal(readyInfo.capabilities.imageInput, true);

  const session = await withImages.createConversation();
  const blocks = [
    { type: 'text', text: 'INSPECT_BLOCKS' },
    {
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      uri: 'file:///tmp/.hh-attachments/a1/shot.png',
    },
    {
      type: 'resource_link',
      uri: 'file:///tmp/.hh-attachments/a1/spec.md',
      name: 'spec.md',
      mimeType: 'text/markdown',
      title: 'Design Spec',
    },
  ];
  const delivered = await withImages.run(session.id, 'INSPECT_BLOCKS', { inputBlocks: blocks });
  assert.equal(delivered.status, 'completed');
  assert.deepEqual(prompts.read(), [blocks]);
  await withImages.closeSession(session.id);

  const withoutImages = createScriptedHarness({
    env: { ...prompts.env, MOCK_ACP_NO_IMAGE: '1' },
  });
  t.after(() => withoutImages.dispose());
  const noImageInfo = await withoutImages.describe();
  assert.equal(noImageInfo.capabilities.resourceLinks, true);
  assert.equal(noImageInfo.capabilities.imageInput, false);

  const restrictedSession = await withoutImages.createConversation();
  const linkOnly = [
    { type: 'text', text: 'INSPECT_BLOCKS' },
    {
      type: 'resource_link',
      uri: 'file:///tmp/notes.txt',
      name: 'notes.txt',
      mimeType: 'text/plain',
    },
  ];
  const linkRes = await withoutImages.run(restrictedSession.id, 'INSPECT_BLOCKS', {
    inputBlocks: linkOnly,
  });
  assert.equal(linkRes.status, 'completed');
  assert.deepEqual(prompts.read(), [blocks, linkOnly]);

  const rejectedImage = await withoutImages.run(restrictedSession.id, 'INSPECT_BLOCKS', {
    inputBlocks: [
      { type: 'text', text: 'INSPECT_BLOCKS' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  });
  assert.equal(rejectedImage.status, 'failed');
  assert.equal(rejectedImage.failureReason, 'image_input_unsupported');
  assert.equal(rejectedImage.text, '');
  assert.equal(withoutImages.getSession(restrictedSession.id).outcomeUnknown, false);
  assert.deepEqual(prompts.read(), [blocks, linkOnly]);

  // Rejecting an unsupported image before dispatch must keep the session usable for subsequent turns.
  const followUp = await withoutImages.run(restrictedSession.id, 'STILL_USABLE');
  assert.equal(followUp.status, 'completed');
  assert.match(followUp.text, /msg=STILL_USABLE/);
  await withoutImages.closeSession(restrictedSession.id);

  const unavailable = createScriptedHarness({
    command: join(process.cwd(), 'nonexistent-agy-binary'),
  });
  t.after(() => unavailable.dispose());
  const unavailableInfo = await unavailable.describe();
  assert.equal(unavailableInfo.availability, 'unavailable');
  assert.equal(unavailableInfo.capabilities.imageInput, false);
});

test('Antigravity sends attachments only on the initial prompt of a steered run', async (t) => {
  const prompts = recordPrompts(t);
  const harness = createScriptedHarness({ env: prompts.env });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const inputBlocks = [
    { type: 'text', text: 'STEERABLE' },
    { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
  ];
  const handle = harness.startRun(session.id, 'STEERABLE', { inputBlocks });
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  assert.deepEqual(await harness.steer(handle.id, 'FOLLOW_UP'), { status: 'accepted' });
  assert.equal((await handle.result).status, 'completed');
  assert.deepEqual(prompts.read(), [inputBlocks, [{ type: 'text', text: 'FOLLOW_UP' }]]);
  await harness.closeSession(session.id);
});

test('Antigravity driver steers in-flight turns (including chained steers) within one observed run', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

  const first = await harness.steer(handle.id, 'STEER_HOLD:FIRST');
  assert.deepEqual(first, { status: 'accepted' });

  const second = await harness.steer(handle.id, 'SECOND');
  assert.deepEqual(second, { status: 'accepted' });

  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'P1_START|STEERED:STEER_HOLD:FIRST|STEERED:SECOND');

  await assert.rejects(() => harness.steer(handle.id, 'LATE'), RunNotActiveError);
  await harness.closeSession(session.id);
});

test('Antigravity driver advertises steer only for supporting peers and rejects unsupported peers cleanly', async (t) => {
  for (const [label, env] of [
    ['non-antigravity ACP peer', { ...process.env, MOCK_ACP_NO_AGY_META: '1' }],
    ['pre-1.5 Antigravity peer', { ...process.env, MOCK_ACP_VERSION: '1.4.9' }],
    ['1.5.0 prerelease peer', { ...process.env, MOCK_ACP_VERSION: '1.5.0-rc.1' }],
    ['explicit steer=false metadata', { ...process.env, MOCK_ACP_STEER_META_FALSE: '1' }],
  ]) {
    await t.test(label, async (st) => {
      const harness = createScriptedHarness({ env });
      st.after(() => harness.dispose());

      const info = await harness.describe();
      assert.equal(info.availability, 'ready');
      assert.equal(info.capabilities.steer, false);
      assert.equal(info.capabilities.currentRunSteer, false);

      const session = await harness.createConversation();
      const handle = harness.startRun(session.id, 'HANG');
      await handle.accepted;

      const receipt = await harness.steer(handle.id, 'SHOULD_NOT_STEER');
      assert.equal(receipt.status, 'not_supported');
      assert.equal(receipt.disposition, 'next-turn');

      await harness.interrupt(handle.id);
      const result = await handle.result;
      assert.equal(result.status, 'cancelled');
    });
  }
});

test('Antigravity driver handles steer with cancellation and permission interactions', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({ permission: 'ask' });

  // 1. Steer rejected while client approval is pending; original run remains healthy.
  const permHandle = harness.startRun(session.id, 'NEED_PERMISSION');
  const approvalEvent = await waitForEvent(permHandle, (e) => e.type === 'approval.requested');
  const duringApproval = await harness.steer(permHandle.id, 'WHILE_WAITING_APPROVAL');
  assert.equal(duringApproval.status, 'not_supported');
  assert.equal(duringApproval.disposition, 'next-turn');
  assert.equal(duringApproval.reason, 'approval_pending');

  await harness.respondApproval(permHandle.id, approvalEvent.request.id, 'allow');
  const permResult = await permHandle.result;
  assert.equal(permResult.status, 'completed');
  assert.equal(permResult.text, 'APPROVED');

  // 2. Permission requested after steering still routes through the same observed run.
  const steeredPermHandle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(
    steeredPermHandle,
    (e) => e.type === 'text.delta' && e.text.includes('P1_START'),
  );
  const steerToPerm = await harness.steer(steeredPermHandle.id, 'STEER_PERMISSION');
  assert.deepEqual(steerToPerm, { status: 'accepted' });
  const steeredApproval = await waitForEvent(
    steeredPermHandle,
    (e) => e.type === 'approval.requested',
  );
  await harness.respondApproval(steeredPermHandle.id, steeredApproval.request.id, 'allow');
  const steeredPermRes = await steeredPermHandle.result;
  assert.equal(steeredPermRes.status, 'completed');
  assert.equal(steeredPermRes.text, 'P1_START|STEER_PERM:allow');

  // 3. Peer-side RPC rejection (e.g. question pending) rolls back handoff and keeps P1 intact.
  const questionHandle = harness.startRun(session.id, 'STEERABLE_QUESTION');
  await waitForEvent(questionHandle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  const rejectedOnWire = await harness.steer(questionHandle.id, 'DURING_QUESTION');
  assert.equal(rejectedOnWire.status, 'not_supported');
  assert.equal(rejectedOnWire.disposition, 'next-turn');
  assert.equal(rejectedOnWire.reason, 'approval_pending');
  const questionRes = await questionHandle.result;
  assert.equal(questionRes.status, 'completed');
  assert.equal(questionRes.text, 'P1_START|P1_DONE');

  // 4. Interrupt after steer cancels the handed-off prompt cleanly.
  const cancelHandle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(cancelHandle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));
  const accepted = await harness.steer(cancelHandle.id, 'STEER_HOLD:BEFORE_CANCEL');
  assert.deepEqual(accepted, { status: 'accepted' });
  await harness.interrupt(cancelHandle.id);
  const cancelled = await cancelHandle.result;
  assert.equal(cancelled.status, 'cancelled');

  await harness.closeSession(session.id);
});

test('Antigravity driver maps peer steer rejection to next-turn and keeps active prompt intact', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_ACP_REJECT_STEER: '1' },
  });
  t.after(() => harness.dispose());

  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

  const receipt = await harness.steer(handle.id, 'REJECTED_STEER');
  assert.equal(receipt.status, 'not_supported');
  assert.equal(receipt.disposition, 'next-turn');

  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'P1_START|P1_DONE');
  await harness.closeSession(session.id);
});

test('Antigravity driver reports unknown when transport drops or steer acknowledgement times out', async (t) => {
  await t.test('transport drop during steer', async (st) => {
    const harness = createScriptedHarness({
      env: { ...process.env, MOCK_ACP_DROP_ON_STEER: '1' },
    });
    st.after(() => harness.dispose());

    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'STEERABLE');
    await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

    const receipt = await harness.steer(handle.id, 'CRASH_ON_STEER');
    assert.deepEqual(receipt, { status: 'unknown' });

    const result = await handle.result;
    assert.equal(result.status, 'unknown');
    assert.equal(result.failureReason, 'runtime_connection_lost');
  });

  await t.test('steer acknowledgement timeout leaves active run alive', async (st) => {
    const harness = createScriptedHarness({
      timeoutMs: 250,
      env: { ...process.env, MOCK_ACP_HANG_STEER: '1' },
    });
    st.after(() => harness.dispose());

    const session = await harness.createConversation();
    const handle = harness.startRun(session.id, 'STEERABLE');
    await waitForEvent(handle, (e) => e.type === 'text.delta' && e.text.includes('P1_START'));

    const receipt = await harness.steer(handle.id, 'UNACKED_STEER');
    assert.deepEqual(receipt, { status: 'unknown' });

    // The underlying session was not killed by the steer timeout, so interrupt still works.
    await harness.interrupt(handle.id);
    const result = await handle.result;
    assert.equal(result.status, 'cancelled');
  });
});

async function startSteeringCase(t) {
  const harness = createScriptedHarness({ timeoutMs: 550 });
  t.after(() => harness.dispose());
  const session = await harness.createConversation();
  const handle = harness.startRun(session.id, 'STEERABLE');
  await waitForEvent(
    handle,
    (event) => event.type === 'text.delta' && event.text.includes('P1_START'),
  );
  return { harness, handle };
}

test(
  'steering regression F1: a processed prompt followed by a generic error is not safe to retry',
  { timeout: 10000 },
  async (t) => {
    const { harness, handle } = await startSteeringCase(t);
    const receipt = await harness.steer(handle.id, 'PROCESSED_WITH_ERROR');
    const result = await handle.result;
    t.diagnostic(JSON.stringify({ receipt, status: result.status, text: result.text }));
    assert.match(result.text, /ALREADY_HANDLED/);
    assert.equal(receipt.status, 'unknown');
    assert.notEqual(receipt.disposition, 'next-turn');
    assert.equal(result.status, 'completed');
    assert.match(result.text, /ORIGINAL_DONE/);
  },
);

for (const [control, status, failureReason] of [
  ['BATCHED_REJECTION', 'completed', undefined],
  ['REJECT_AFTER_END', 'completed', undefined],
  ['REJECT_AFTER_LIMIT', 'failed', 'model_context_exceeded'],
]) {
  test(
    'steering regression F2: retain original result for ' + control,
    { timeout: 10000 },
    async (t) => {
      const { harness, handle } = await startSteeringCase(t);
      const receipt = await harness.steer(handle.id, control);
      const result = await handle.result;
      t.diagnostic(
        JSON.stringify({ receipt, status: result.status, failureReason: result.failureReason }),
      );
      assert.deepEqual(
        [receipt.status, receipt.disposition, result.status, result.failureReason],
        ['not_supported', 'next-turn', status, failureReason],
      );
      assert.match(result.text, /ORIGINAL_DONE/);
    },
  );
}

test('Antigravity emits a correlated late acceptance before the run ends', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  const identity = { inputId: 'follow-up', attemptId: 'first-attempt' };
  assert.deepEqual(await harness.steer(handle.id, 'LATE_ACCEPTED', identity), {
    status: 'unknown',
  });
  const event = await waitForEvent(handle, (item) => item.type === 'steer.updated');
  assert.equal(event.inputId, identity.inputId);
  assert.equal(event.attemptId, identity.attemptId);
  assert.deepEqual(event.receipt, { status: 'accepted' });
  assert.match((await handle.result).text, /LATE_OUTPUT/);
});

test(
  'steering regression F3: a late rejection must not detach an accepted third prompt',
  { timeout: 10000 },
  async (t) => {
    const { harness, handle } = await startSteeringCase(t);
    const identity = { inputId: 'second', attemptId: 'first-attempt' };
    const second = await harness.steer(handle.id, 'SECOND_UNCONFIRMED', identity);
    assert.equal(second.status, 'unknown');
    const third = await harness.steer(handle.id, 'THIRD_DURING_UNCERTAINTY');
    assert.deepEqual(third, {
      status: 'not_supported',
      disposition: 'next-turn',
      reason: 'steer_pending',
    });
    const event = await waitForEvent(handle, (item) => item.type === 'steer.updated');
    assert.equal(event.inputId, identity.inputId);
    assert.equal(event.attemptId, identity.attemptId);
    assert.equal(event.receipt.status, 'not_supported');
    const result = await handle.result;
    assert.equal(result.status, 'completed');
    assert.doesNotMatch(result.text, /THIRD_HANDLED/);
  },
);

test('a steered prompt can be accepted and then hit the token limit', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  const receipt = await harness.steer(handle.id, 'STEER_LIMIT', {
    inputId: 'follow-up',
    attemptId: 'first',
  });
  assert.deepEqual(receipt, { status: 'accepted' });
  const result = await handle.result;
  assert.equal(result.status, 'failed');
  assert.equal(result.failureReason, 'model_context_exceeded');
  assert.match(result.text, /STEERED:STEER_LIMIT/);
});

test('an empty ACP reply cannot acknowledge a steer', async (t) => {
  const { harness, handle } = await startSteeringCase(t);
  assert.deepEqual(await harness.steer(handle.id, 'MALFORMED_ACK'), { status: 'unknown' });
  assert.equal((await handle.result).status, 'completed');
});

test('Antigravity includes cachedReadTokens in total inputTokens for usage updates and prompt results', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const session = await harness.createConversation({
    model: { id: 'gemini-4-neon-high' },
    permission: 'full',
  });
  const handle = harness.startRun(session.id, 'CACHED_USAGE');
  const usages = [];
  for await (const event of handle.events()) {
    if (event.type === 'usage.updated') usages.push(event.usage);
  }
  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'CACHED_OK');
  assert.deepEqual(usages, [
    {
      inputTokens: 160,
      cachedInputTokens: 150,
      outputTokens: 4,
      reasoningOutputTokens: 2,
      totalTokens: 164,
    },
    {
      inputTokens: 255,
      cachedInputTokens: 200,
      outputTokens: 12,
      reasoningOutputTokens: 6,
      totalTokens: 267,
    },
  ]);

  await harness.closeSession(session.id);
});
