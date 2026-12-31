import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Harness } from '@hi-harness/harness-adapter';
import { createDriver } from '@hi-harness/harness-driver-kimi/build';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createTempContext(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hh-kimi-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logFile = join(dir, 'events.jsonl');
  const stateFile = join(dir, 'state.json');
  const sideEffectFile = join(dir, 'effects.txt');
  return {
    dir,
    logFile,
    stateFile,
    sideEffectFile,
    readLog: () =>
      existsSync(logFile)
        ? readFileSync(logFile, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [],
    readEffects: () =>
      existsSync(sideEffectFile) ? Number(readFileSync(sideEffectFile, 'utf8').trim() || '0') : 0,
  };
}

function createScriptedHarness(t, ctx, envOverrides = {}, driverOverrides = {}) {
  const harness = new Harness(
    createDriver({
      cwd: ctx.dir,
      command: process.execPath,
      commandArgs: [fixture],
      timeoutMs: 2_000,
      env: {
        ...process.env,
        MOCK_KIMI_LOG: ctx.logFile,
        MOCK_KIMI_STATE_FILE: ctx.stateFile,
        MOCK_KIMI_SIDE_EFFECT_FILE: ctx.sideEffectFile,
        ...envOverrides,
      },
      ...driverOverrides,
    }),
  );
  t.after(() => harness.dispose());
  return harness;
}

async function waitForEvent(handle, predicate) {
  for await (const event of handle.events()) {
    if (predicate(event)) return event;
  }
  throw new Error('Expected run event before stream ended');
}

test('KimiDriver copies commandArgs and env defensively before spawning', async (t) => {
  const ctx = createTempContext(t);
  const args = [fixture];
  const env = {
    ...process.env,
    MOCK_KIMI_LOG: ctx.logFile,
    MOCK_KIMI_STATE_FILE: ctx.stateFile,
    MOCK_KIMI_SIDE_EFFECT_FILE: ctx.sideEffectFile,
    MOCK_KIMI_VERSION: '2.10.2',
  };
  const harness = new Harness(
    createDriver({
      cwd: ctx.dir,
      command: process.execPath,
      commandArgs: args,
      timeoutMs: 2_000,
      env,
    }),
  );
  t.after(() => harness.dispose());

  // Mutate caller-owned objects after construction; spawned child must see the originals.
  args.push('--mutated');
  env.MOCK_KIMI_VERSION = 'mutated';

  const info = await harness.describe();
  assert.equal(info.version, '2.10.2');
  const spawnEvent = ctx.readLog().find((entry) => entry.method === 'spawn');
  assert.deepEqual(spawnEvent.argv, [fixture, 'acp']);
});

test('KimiDriver negotiates capabilities, launches with acp, and probes models dynamically', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);

  const info = await harness.describe();
  assert.equal(info.name, 'kimi');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '2.10.2');
  assert.equal(info.capabilities.tools, true);
  assert.equal(info.capabilities.resume, true);
  assert.equal(info.capabilities.interrupt, true);
  assert.equal(info.capabilities.steer, false);
  assert.equal(info.capabilities.nativeApprovals, 'run');
  assert.equal(info.capabilities.resourceLinks, true);
  assert.equal(info.capabilities.imageInput, true);

  const declared = await harness.describeCapabilities();
  assert.equal(declared.capabilities['session.create'].status, 'supported');
  assert.equal(declared.capabilities['session.resume'].status, 'supported');
  assert.equal(declared.capabilities['history.search'].status, 'supported');
  assert.equal(declared.capabilities['session.updateModel'].status, 'supported');
  assert.equal(declared.capabilities['session.fork'].status, 'unsupported');

  const models = await harness.listModels();
  assert.deepEqual(
    models.map(({ id, isDefault, reasoningEfforts, defaultReasoningEffort, source }) => ({
      id,
      isDefault,
      reasoningEfforts,
      defaultReasoningEffort,
      source,
    })),
    [
      {
        id: 'alpha',
        isDefault: true,
        reasoningEfforts: ['low', 'high', 'max'],
        defaultReasoningEffort: 'high',
        source: 'native',
      },
      {
        id: 'beta',
        isDefault: false,
        reasoningEfforts: ['on', 'off'],
        defaultReasoningEffort: 'on',
        source: 'native',
      },
    ],
  );

  const events = ctx.readLog();
  const spawnEvent = events.find((entry) => entry.method === 'spawn');
  assert.deepEqual(spawnEvent.argv, [fixture, 'acp']);
  assert.ok(events.some((entry) => entry.method === 'session/delete'));
});

test('KimiDriver fails closed on unexpected agent identity or protocol version', async (t) => {
  for (const [label, env] of [
    ['wrong agent name', { MOCK_KIMI_AGENT_NAME: 'other-agent' }],
    ['wrong protocol version', { MOCK_KIMI_PROTOCOL_VERSION: '2' }],
  ]) {
    await t.test(label, async (st) => {
      const ctx = createTempContext(st);
      const harness = createScriptedHarness(st, ctx, env);
      const info = await harness.describe();
      assert.equal(info.availability, 'unavailable');
      await assert.rejects(harness.createConversation(), /unavailable/i);
    });
  }
});

test('KimiDriver propagates AUTH_REQUIRED (-32000) during discovery and session creation', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx, { MOCK_KIMI_AUTH_ERROR_ON: 'session/new' });

  await assert.rejects(harness.listModels(), (error) => error?.code === -32000);
  await assert.rejects(harness.createConversation(), (error) => error?.code === -32000);
});

test('KimiDriver maps AUTH_REQUIRED (-32000) during prompt execution accurately', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx, { MOCK_KIMI_AUTH_ERROR_ON: 'session/prompt' });

  const models = await harness.listModels();
  assert.equal(models.length, 2);

  const session = await harness.createConversation();
  const result = await harness.run(session.id, 'HELLO');
  assert.equal(result.status, 'failed');
  assert.equal(result.failureReason, 'model_authorization_failed');
  await harness.closeSession(session.id);
});

test('KimiDriver applies model before thought_level, verifies configOptions, and supports next-turn switches', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);

  const session = await harness.createConversation({
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  const first = await harness.run(session.id, 'INSPECT');
  assert.equal(first.status, 'completed');
  const firstPayload = JSON.parse(first.text);
  assert.equal(firstPayload.model, 'beta');
  assert.equal(firstPayload.thinking, 'off');

  const configCalls = ctx
    .readLog()
    .filter((entry) => entry.method === 'session/set_config_option')
    .map((entry) => [entry.params.configId, entry.params.value]);
  assert.deepEqual(configCalls, [
    ['model', 'beta'],
    ['thinking', 'off'],
  ]);

  // Cross-model invalid reasoning effort must fail and roll back to beta/off.
  await assert.rejects(
    harness.setSessionModel(session.id, { id: 'beta', reasoningEffort: 'max' }),
    /Unsupported thought level|unconfirmed/i,
  );
  const afterInvalid = JSON.parse((await harness.run(session.id, 'INSPECT')).text);
  assert.equal(afterInvalid.model, 'beta');
  assert.equal(afterInvalid.thinking, 'off');

  // Next-turn switch updates in place and keeps native session identity.
  const updated = await harness.setSessionModel(session.id, {
    id: 'alpha',
    reasoningEffort: 'max',
  });
  assert.equal(updated.nativeId, session.nativeId);
  const second = JSON.parse((await harness.run(session.id, 'INSPECT')).text);
  assert.equal(second.model, 'alpha');
  assert.equal(second.thinking, 'max');

  await harness.closeSession(session.id);
});

test('KimiDriver rejects unconfirmed model or reasoning configOptions responses', async (t) => {
  for (const [label, env] of [
    ['unconfirmed model', { MOCK_KIMI_UNCONFIRMED_MODEL: '1' }],
    ['unconfirmed thinking', { MOCK_KIMI_UNCONFIRMED_THINKING: '1' }],
  ]) {
    await t.test(label, async (st) => {
      const ctx = createTempContext(st);
      const harness = createScriptedHarness(st, ctx, env);
      await assert.rejects(
        harness.createConversation({ model: { id: 'beta', reasoningEffort: 'off' } }),
        /unconfirmed/i,
      );
    });
  }
});

test('KimiDriver streams deltas, reports usage, and cancels in-flight prompts cleanly', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);
  const session = await harness.createConversation();

  const handle = harness.startRun(session.id, 'STREAM');
  const events = [];
  for await (const event of handle.events()) events.push(event);
  const result = await handle.result;
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'one-two-three');
  assert.equal(
    events
      .filter((event) => event.type === 'text.delta')
      .map((event) => event.text)
      .join(''),
    'one-two-three',
  );
  assert.ok(
    events.some((event) => event.type === 'usage.updated' && event.usage.totalTokens === 9),
  );

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await waitForEvent(cancelHandle, (event) => event.type === 'text.delta');
  await harness.interrupt(cancelHandle.id);
  const cancelled = await cancelHandle.result;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.text, 'started-');

  await harness.closeSession(session.id);
});

test('KimiDriver forwards text, image, and resource_link blocks and gates images on capability', async (t) => {
  const ctxWithImages = createTempContext(t);
  const withImages = createScriptedHarness(t, ctxWithImages);
  const session = await withImages.createConversation();

  const blocks = [
    { type: 'text', text: 'INSPECT' },
    {
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      uri: 'file:///tmp/sample.png',
    },
    {
      type: 'resource_link',
      uri: 'file:///tmp/notes.md',
      name: 'notes.md',
      mimeType: 'text/markdown',
      title: 'Notes',
    },
  ];
  const delivered = await withImages.run(session.id, 'INSPECT', { inputBlocks: blocks });
  assert.equal(delivered.status, 'completed');
  assert.deepEqual(JSON.parse(delivered.text).blocks, blocks);
  await withImages.closeSession(session.id);

  const ctxNoImages = createTempContext(t);
  const withoutImages = createScriptedHarness(t, ctxNoImages, { MOCK_KIMI_NO_IMAGE: '1' });
  const info = await withoutImages.describe();
  assert.equal(info.capabilities.imageInput, false);
  assert.equal(info.capabilities.resourceLinks, true);

  const restricted = await withoutImages.createConversation();
  const rejected = await withoutImages.run(restricted.id, 'INSPECT', {
    inputBlocks: [
      { type: 'text', text: 'INSPECT' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ],
  });
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.failureReason, 'image_input_unsupported');
  assert.equal(
    ctxNoImages.readLog().filter((entry) => entry.method === 'session/prompt').length,
    0,
  );

  // Text and resource_link remain usable after pre-dispatch image rejection.
  const linkBlocks = [
    { type: 'text', text: 'INSPECT' },
    { type: 'resource_link', uri: 'file:///tmp/doc.txt', name: 'doc.txt', mimeType: 'text/plain' },
  ];
  const linkRes = await withoutImages.run(restricted.id, 'INSPECT', { inputBlocks: linkBlocks });
  assert.equal(linkRes.status, 'completed');
  assert.deepEqual(JSON.parse(linkRes.text).blocks, linkBlocks);
  await withoutImages.closeSession(restricted.id);
});

test('KimiDriver mounts loopback HTTP MCP tools and gates them on mcpCapabilities.http', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);
  let calls = 0;
  harness.mount({
    id: 'kimi-test-tools',
    version: '1.0.0',
    tools: [
      {
        name: 'counter',
        description: 'Increment test counter',
        inputSchema: {
          type: 'object',
          properties: { label: { type: 'string' } },
          required: ['label'],
        },
        execute: async (input) => {
          calls += 1;
          return { label: input.label, calls };
        },
      },
    ],
  });

  const session = await harness.createConversation();
  const result = await harness.run(session.id, 'CALL_MCP');
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'MCP={"label":"kimi","calls":1}');
  assert.equal(calls, 1);
  await harness.closeSession(session.id);

  const ctxNoHttp = createTempContext(t);
  const noHttp = createScriptedHarness(t, ctxNoHttp, { MOCK_KIMI_NO_HTTP_MCP: '1' });
  noHttp.mount({
    id: 'kimi-test-tools',
    version: '1.0.0',
    tools: [
      {
        name: 'counter',
        description: 'Increment test counter',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => ({ ok: true }),
      },
    ],
  });
  const info = await noHttp.describe();
  assert.equal(info.capabilities.tools, false);
  await assert.rejects(noHttp.createConversation(), /HTTP MCP/i);
});

test('KimiDriver enforces one-time permissions: deny causes zero side effects, allow causes exactly one', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);
  const session = await harness.createConversation({ permission: 'ask' });

  // Rejection must use reject_once and produce zero side effects.
  const denyHandle = harness.startRun(session.id, 'PERMISSION_SIDE_EFFECT');
  const denyReq = await waitForEvent(denyHandle, (event) => event.type === 'approval.requested');
  await harness.respondApproval(denyHandle.id, denyReq.request.id, 'deny');
  const denyResult = await denyHandle.result;
  assert.equal(denyResult.status, 'completed');
  assert.equal(denyResult.text, 'OUTCOME=deny;EFFECTS=0');
  assert.equal(ctx.readEffects(), 0);

  // Even when allow_always appears first, approval must select allow_once and execute once.
  const allowHandle = harness.startRun(session.id, 'PERMISSION_SIDE_EFFECT');
  const allowReq = await waitForEvent(allowHandle, (event) => event.type === 'approval.requested');
  await harness.respondApproval(allowHandle.id, allowReq.request.id, 'allow');
  const allowResult = await allowHandle.result;
  assert.equal(allowResult.status, 'completed');
  assert.equal(allowResult.text, 'OUTCOME=once;EFFECTS=1');
  assert.equal(ctx.readEffects(), 1);

  // When only allow_always is offered, cancel safely with zero additional side effects.
  const alwaysOnlyHandle = harness.startRun(session.id, 'PERMISSION_ONLY_ALWAYS');
  const alwaysReq = await waitForEvent(
    alwaysOnlyHandle,
    (event) => event.type === 'approval.requested',
  );
  await harness.respondApproval(alwaysOnlyHandle.id, alwaysReq.request.id, 'allow');
  const alwaysResult = await alwaysOnlyHandle.result;
  assert.equal(alwaysResult.status, 'completed');
  assert.equal(alwaysResult.text, 'OUTCOME=cancelled;EFFECTS=1');
  assert.equal(ctx.readEffects(), 1);

  await harness.closeSession(session.id);
});

test('KimiDriver isolates multiple concurrent sessions and cleans up cleanly', async (t) => {
  const ctx = createTempContext(t);
  const harness = createScriptedHarness(t, ctx);

  const first = await harness.createConversation({
    model: { id: 'alpha', reasoningEffort: 'low' },
  });
  const second = await harness.createConversation({
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  assert.notEqual(first.nativeId, second.nativeId);

  const [res1, res2] = await Promise.all([
    harness.run(first.id, 'WAIT_SESSION:first'),
    harness.run(second.id, 'WAIT_SESSION:second'),
  ]);

  assert.equal(res1.status, 'completed');
  assert.equal(res2.status, 'completed');
  assert.deepEqual(JSON.parse(res1.text), {
    sessionId: first.nativeId,
    tag: 'first',
    model: 'alpha',
    thinking: 'low',
  });
  assert.deepEqual(JSON.parse(res2.text), {
    sessionId: second.nativeId,
    tag: 'second',
    model: 'beta',
    thinking: 'off',
  });

  await harness.closeSession(first.id);
  const stillAlive = JSON.parse((await harness.run(second.id, 'INSPECT')).text);
  assert.equal(stillAlive.sessionId, second.nativeId);
  assert.equal(stillAlive.model, 'beta');
  assert.equal(stillAlive.thinking, 'off');
  await harness.closeSession(second.id);
});

test('KimiDriver negotiates session/resume vs session/load and avoids duplicate execution after disconnect', async (t) => {
  // 1. Prefer session/resume when advertised and preserve state across processes.
  const ctx = createTempContext(t);
  const harness1 = createScriptedHarness(t, ctx);
  const session = await harness1.createConversation({
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  const uncertain = await harness1.run(session.id, 'STUCK_DISCONNECT');
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.failureReason, 'runtime_connection_lost');
  assert.equal(uncertain.text, 'partial-');
  assert.equal(ctx.readEffects(), 1);
  assert.equal(harness1.getSession(session.id).outcomeUnknown, true);
  await assert.rejects(
    harness1.run(session.id, 'SHOULD_NOT_REDISPATCH'),
    /reconciliation required/i,
  );
  assert.equal(ctx.readEffects(), 1);

  const harness2 = createScriptedHarness(t, ctx);
  const resumed = await harness2.continueConversation(session.nativeId);
  assert.equal(resumed.nativeId, session.nativeId);
  const afterResume = JSON.parse((await harness2.run(resumed.id, 'INSPECT')).text);
  assert.equal(afterResume.model, 'beta');
  assert.equal(afterResume.thinking, 'off');
  assert.equal(afterResume.effects, 1);
  assert.ok(ctx.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctx.readLog().filter((entry) => entry.method === 'session/load').length, 0);
  await harness2.closeSession(resumed.id);

  // 2. Fall back to session/load when session/resume is absent, ignoring replayed history.
  const ctxLoad = createTempContext(t);
  const loadH1 = createScriptedHarness(t, ctxLoad, { MOCK_KIMI_NO_RESUME: '1' });
  const loadSes = await loadH1.createConversation();
  assert.equal((await loadH1.run(loadSes.id, 'INSPECT')).status, 'completed');
  await loadH1.closeSession(loadSes.id);

  const loadH2 = createScriptedHarness(t, ctxLoad, { MOCK_KIMI_NO_RESUME: '1' });
  const loaded = await loadH2.continueConversation(loadSes.nativeId);
  const loadRun = loadH2.startRun(loaded.id, 'STREAM');
  const loadEvents = [];
  for await (const event of loadRun.events()) loadEvents.push(event);
  const loadRes = await loadRun.result;
  assert.equal(loadRes.status, 'completed');
  assert.equal(loadRes.text, 'one-two-three');
  assert.ok(ctxLoad.readLog().some((entry) => entry.method === 'session/load'));
  await loadH2.closeSession(loaded.id);

  // 3. Report resume unsupported when neither resume nor loadSession is advertised.
  const ctxNone = createTempContext(t);
  const noResumeHarness = createScriptedHarness(t, ctxNone, {
    MOCK_KIMI_NO_RESUME: '1',
    MOCK_KIMI_NO_LOAD: '1',
  });
  const noneCaps = await noResumeHarness.describeCapabilities();
  assert.equal(noneCaps.capabilities['session.resume'].status, 'unsupported');
  await assert.rejects(
    noResumeHarness.continueConversation('kimi-ses-missing'),
    /session\.resume unsupported|unavailable/i,
  );
});

test('KimiDriver propagates resume failures without creating a session or replaying a prompt', async (t) => {
  const ctxMissing = createTempContext(t);
  const missingHarness = createScriptedHarness(t, ctxMissing);
  await assert.rejects(
    missingHarness.continueConversation('kimi-ses-does-not-exist'),
    (error) => error?.code === -32602 && /Unknown session/.test(error.message),
  );
  assert.ok(ctxMissing.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctxMissing.readLog().filter((entry) => entry.method === 'session/new').length, 0);
  assert.equal(ctxMissing.readLog().filter((entry) => entry.method === 'session/prompt').length, 0);

  const ctxUnknownId = createTempContext(t);
  const unknownIdHarness = createScriptedHarness(t, ctxUnknownId, {
    MOCK_KIMI_RESUME_ERROR: 'unknown_session_id',
  });
  await assert.rejects(
    unknownIdHarness.continueConversation('session_00000000-0000-0000-0000-000000000000'),
    (error) => error?.code === -32602 && /Unknown sessionId/.test(error.message),
  );
  assert.ok(ctxUnknownId.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctxUnknownId.readLog().filter((entry) => entry.method === 'session/new').length, 0);
  assert.equal(
    ctxUnknownId.readLog().filter((entry) => entry.method === 'session/prompt').length,
    0,
  );

  const ctxInvalid = createTempContext(t);
  const invalidHarness = createScriptedHarness(t, ctxInvalid, {
    MOCK_KIMI_RESUME_ERROR: 'invalid_params',
  });
  await assert.rejects(
    invalidHarness.continueConversation('kimi-ses-invalid-params'),
    (error) => error?.code === -32602 && /Invalid params/.test(error.message),
  );
  assert.ok(ctxInvalid.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctxInvalid.readLog().filter((entry) => entry.method === 'session/new').length, 0);
  assert.equal(ctxInvalid.readLog().filter((entry) => entry.method === 'session/prompt').length, 0);

  const ctxAuth = createTempContext(t);
  const authHarness = createScriptedHarness(t, ctxAuth, {
    MOCK_KIMI_RESUME_ERROR: 'auth_required',
  });
  await assert.rejects(
    authHarness.continueConversation('kimi-ses-auth'),
    (error) => error?.code === -32000 && error?.reason === 'model_authorization_failed',
  );
  assert.ok(ctxAuth.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctxAuth.readLog().filter((entry) => entry.method === 'session/new').length, 0);
  assert.equal(ctxAuth.readLog().filter((entry) => entry.method === 'session/prompt').length, 0);

  const ctxDisc = createTempContext(t);
  const discHarness = createScriptedHarness(t, ctxDisc, {
    MOCK_KIMI_RESUME_ERROR: 'disconnect',
  });
  await assert.rejects(
    discHarness.continueConversation('kimi-ses-disconnect'),
    (error) => error instanceof Error,
  );
  assert.ok(ctxDisc.readLog().some((entry) => entry.method === 'session/resume'));
  assert.equal(ctxDisc.readLog().filter((entry) => entry.method === 'session/new').length, 0);
  assert.equal(ctxDisc.readLog().filter((entry) => entry.method === 'session/prompt').length, 0);
});

test('KimiDriver reports signed-out unavailability in live mode while probeOnly checks initialize only', async (t) => {
  const ctxProbe = createTempContext(t);
  const probeHarness = new Harness(
    createDriver({
      cwd: ctxProbe.dir,
      command: process.execPath,
      commandArgs: [fixture],
      probeOnly: true,
      env: {
        ...process.env,
        MOCK_KIMI_LOG: ctxProbe.logFile,
        MOCK_KIMI_AUTH_ERROR_ON: 'session/new',
      },
    }),
  );
  t.after(() => probeHarness.dispose());
  const probeInfo = await probeHarness.describe();
  assert.equal(probeInfo.availability, 'ready');
  assert.equal(probeInfo.version, '2.10.2');
  assert.equal(ctxProbe.readLog().filter((entry) => entry.method === 'session/new').length, 0);

  const ctxLive = createTempContext(t);
  const liveHarness = createScriptedHarness(t, ctxLive, {
    MOCK_KIMI_AUTH_ERROR_ON: 'session/new',
  });
  const liveInfo = await liveHarness.describe();
  assert.equal(liveInfo.availability, 'unavailable');
  assert.match(liveInfo.unavailableReason ?? '', /kimi login/);
  await assert.rejects(
    liveHarness.createConversation(),
    (error) => error?.code === -32000 && error?.reason === 'model_authorization_failed',
  );
});
