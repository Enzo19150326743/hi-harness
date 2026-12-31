import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHarness } from '@hi-harness/harness-adapter';

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/mock-acp.mjs');

function createScriptedHarness(overrides = {}) {
  return createHarness('trae', {
    cwd: process.cwd(),
    command: process.execPath,
    commandArgs: [fixture],
    ...overrides,
  });
}

test('TRAE CLI driver discovers models, runs turns with model and reasoning effort, and handles approvals and cancellation', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());

  const info = await harness.describe();
  assert.equal(info.name, 'trae');
  assert.equal(info.availability, 'ready');
  assert.equal(info.version, '0.226.0');

  const models = await harness.listModels();
  assert.equal(models.length, 2);
  assert.equal(models[0]?.id, 'trae-pro');
  assert.equal(models[0]?.isDefault, true);
  assert.deepEqual(models[0]?.reasoningEfforts, ['low', 'medium', 'high', 'max']);
  assert.deepEqual(models[1]?.reasoningEfforts, ['low', 'medium', 'high']);

  const session = await harness.createConversation({
    model: { id: 'trae-lite', reasoningEffort: 'high' },
    permission: 'ask',
    systemPrompt: 'SYS_SESSION',
  });

  const handle = harness.startRun(session.id, 'HELLO');
  const events = [];
  for await (const event of handle.events()) events.push(event);
  const res = await handle.result;
  assert.equal(res.status, 'completed');
  assert.match(res.text, /model=trae-lite/);
  assert.match(res.text, /effort=high/);
  assert.match(res.text, /sys=yes/);
  assert.ok(
    events.some((event) => event.type === 'usage.updated' && event.usage.totalTokens === 15),
  );

  const permHandle = harness.startRun(session.id, 'NEED_PERMISSION');
  const permEvents = [];
  for await (const event of permHandle.events()) {
    permEvents.push(event);
    if (event.type === 'approval.requested') {
      await harness.respondApproval(permHandle.id, event.request.id, 'allow');
    }
  }
  const permRes = await permHandle.result;
  assert.equal(permRes.status, 'completed');
  assert.equal(permRes.text, 'APPROVED');
  assert.ok(permEvents.some((event) => event.type === 'approval.requested'));

  const cancelHandle = harness.startRun(session.id, 'HANG');
  await cancelHandle.accepted;
  await harness.interrupt(cancelHandle.id);
  const cancelRes = await cancelHandle.result;
  assert.equal(cancelRes.status, 'cancelled');

  await harness.closeSession(session.id);
});

test('TRAE CLI driver keeps global flags before the ACP server arguments', async (t) => {
  const scripted = createScriptedHarness({ commandArgs: [fixture, '--profile', 'work'] });
  t.after(() => scripted.dispose());
  assert.equal((await scripted.describe()).availability, 'ready');
  if (process.platform === 'win32') return;
  const dir = await mkdtemp(join(tmpdir(), 'trae-driver-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const wrapper = join(dir, 'traecli');
  await writeFile(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, {
    mode: 0o755,
  });
  const flagged = createScriptedHarness({ command: wrapper, commandArgs: ['--profile', 'work'] });
  t.after(() => flagged.dispose());
  assert.equal((await flagged.describe()).availability, 'ready');
});

test('TRAE CLI driver accepts thought_level as the reasoning effort category', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_TRAE_THOUGHT_CATEGORY: 'thought_level' },
  });
  t.after(() => harness.dispose());
  const models = await harness.listModels();
  assert.deepEqual(models[0]?.reasoningEfforts, ['low', 'medium', 'high', 'max']);
  const session = await harness.createConversation({
    model: { id: 'trae-pro', reasoningEffort: 'max' },
  });
  const res = await harness.run(session.id, 'HI');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /effort=max/);
  await harness.closeSession(session.id);
});

test('TRAE CLI driver forwards image attachments', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());
  const session = await harness.createConversation({});
  const res = await harness.run(session.id, 'LOOK', {
    inputBlocks: [
      { type: 'text', text: 'LOOK' },
      { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
    ],
  });
  assert.equal(res.status, 'completed');
  assert.match(res.text, /image=1/);
  await harness.closeSession(session.id);
});

test('TRAE CLI driver reports authentication failures and distinguishes probe-only discovery', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_TRAE_AUTH_ERROR: '1' },
  });
  t.after(() => harness.dispose());
  const info = await harness.describe();
  assert.equal(info.availability, 'unavailable');
  assert.match(info.unavailableReason ?? '', /authentication required/i);
  await assert.rejects(
    () => harness.listModels(),
    (error) => error?.reason === 'model_authorization_failed',
  );

  const probe = createScriptedHarness({
    env: { ...process.env, MOCK_TRAE_AUTH_ERROR: '1' },
    probeOnly: true,
  });
  t.after(() => probe.dispose());
  const probeInfo = await probe.describe();
  assert.equal(probeInfo.availability, 'ready');
  assert.equal(probeInfo.version, '0.226.0');
});

test('TRAE CLI driver reports an empty model catalog as unavailable', async (t) => {
  const harness = createScriptedHarness({
    env: { ...process.env, MOCK_TRAE_EMPTY_MODELS: '1' },
  });
  t.after(() => harness.dispose());
  const info = await harness.describe();
  assert.equal(info.availability, 'unavailable');
  assert.match(info.unavailableReason ?? '', /no trae cli models/i);
});

test('TRAE CLI driver resumes a native session after a fresh driver instance', async (t) => {
  const harness = createScriptedHarness();
  t.after(() => harness.dispose());
  const session = await harness.createConversation({
    permission: 'ask',
    systemPrompt: 'SYS_SESSION',
  });
  assert.equal((await harness.run(session.id, 'FIRST')).status, 'completed');
  await harness.closeSession(session.id);

  const harness2 = createScriptedHarness();
  t.after(() => harness2.dispose());
  const resumed = await harness2.resumeSession(session, {
    permission: 'ask',
    systemPrompt: 'SYS_SESSION',
  });
  const res = await harness2.run(resumed.id, 'AFTER_RESUME');
  assert.equal(res.status, 'completed');
  assert.match(res.text, /echo=AFTER_RESUME/);
  await harness2.closeSession(resumed.id);
});
