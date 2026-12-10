import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { EVENT_COLLECTIONS } from '../../packages/storage/dist/index.js';
import { createDiagnosticService } from '../../packages/diagnostics/dist/index.js';
import { ApplicationError } from '../../packages/contracts/dist/index.js';
import { setTimeout as delay } from 'node:timers/promises';

const { unzipSync, strFromU8 } = createRequire(
  new URL('../../packages/diagnostics/package.json', import.meta.url),
)('fflate');
const context = {
  scope: { tenantId: 'test', accountId: 'alice', agentId: 'default' },
  principalId: 'alice',
  requestId: 'diagnostic-test',
  traceId: 'diagnostic-test',
};
const range = { from: '2026-11-05T11:14:00+08:00', to: '2026-11-05T11:16:00+08:00' };
const at = '2026-11-05T03:14:39.000Z';
const earlier = '2026-11-04T03:14:39.000Z';
const hash = (s) => createHash('sha256').update(s).digest('hex');
const source = (id, time = at) => ({
  event: {
    request_id: id,
    timestamp: time,
    client: { os: 'macos', app: 'test', detail: {} },
    body: { text: 'Synthetic message ' + id },
  },
  receive_timestamp: time,
});
const detail = (id, start, end, sourceId) => ({
  run: {
    runId: id,
    conversationId: 'main',
    sessionId: id,
    status: 'failed',
    startedAt: start,
    endedAt: end,
    trigger: sourceId
      ? { kind: 'event', sourceId, summary: 'Synthetic handoff' }
      : { kind: 'human', messageId: 'human' },
    messages: [{ content: [{ type: 'text', text: 'Tool failed' }] }],
  },
  session: {
    sessionId: id,
    profileId: 'test',
    kind: 'codex',
    nativeSessionId: id,
    createdAt: start,
  },
  events: [{ type: 'run.failed', message: 'synthetic failure', at: end }],
});
function decode(result) {
  const bytes = Buffer.from(result.archiveBase64, 'base64');
  assert.equal(result.bytes, bytes.length);
  const files = Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)]),
  );
  assert.deepEqual(Object.keys(files).sort(), [
    'decisions.jsonl',
    'executions.jsonl',
    'manifest.json',
    'runtime.log',
  ]);
  const lines = (name) =>
    files[name].trim() ? files[name].trim().split('\n').map(JSON.parse) : [];
  return {
    files,
    decisions: lines('decisions.jsonl'),
    executions: lines('executions.jsonl'),
    manifest: JSON.parse(files['manifest.json']),
  };
}
async function recordLocalObservation(storage) {
  await storage.stats.usage.upsert(context, {
    id: 'local-model-observation',
    source: 'user',
    scenario: 'main_chat',
    sessionId: 'run',
    title: 'local-model-observation',
    occurredAt: at,
    sequence: 1,
    usage: { inputTokens: 12, outputTokens: 2 },
  });
}
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'hh-diagnostic-'));
  const storage = await openSqliteStorage({ dataRoot: dir });
  t.after(async () => {
    await storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  const put = (collection, id, value, ctx = context) =>
    storage.transaction(
      ctx,
      (tx) => tx.put(collection, { id, expectedRevision: null, value }),
      EVENT_COLLECTIONS.has(collection) ? { stream: 'events' } : undefined,
    );
  return { dir, storage, put };
}

test('ZIP retains per-target judgment, exact handoff, failed execution and only selected scope/time', async (t) => {
  const { dir, storage, put } = await setup(t);
  const received = source('watched-person');
  const batch = {
    batch_id: 'judgment',
    events: ['record', 'do'].map((tag, i) => ({
      ...received,
      decision_result: {
        tag,
        target: { type: i ? 'main_session' : 'goal_session', id: i ? 'main' : 'watch-person' },
      },
    })),
  };
  await put('events', hash('watched-person'), {
    eventId: hash('watched-person'),
    received,
    evaluation: { batchId: 'judgment', decisions: batch.events.map((e) => e.decision_result) },
  });
  await put('event_batches', 'judgment', {
    input: {
      events: [received],
      routing_rules: [{ description: '关注子城', token: 'secret-input-credential' }],
    },
    result: batch,
    evaluatedAt: at,
  });
  await put('event_deliveries', 'handoff', {
    deliveryId: 'handoff',
    parentBatchId: 'judgment',
    target: batch.events[1].decision_result.target,
    summary: 'Main do',
    batch: { batch_id: 'handoff', events: [batch.events[1]] },
  });
  await put(
    'conversation-run-details',
    'run',
    detail('run', at, '2026-11-05T03:20:00.000Z', 'handoff'),
  );
  const orphan = detail('unrelated-run', at, at, null);
  orphan.run.conversationId = 'orphaned-conversation';
  await put('conversation-run-details', orphan.run.runId, orphan);
  await put('conversation-executions', 'run', {
    run: { state: 'failed', error: { code: 'runtime_failed' } },
    credential: 'ledger-credential',
  });
  await put('conversation-views', 'main', { conversationId: 'main', title: '主聊' });
  await put('conversation-views', 'unused', {
    conversationId: 'unused',
    title: 'unrelated conversation',
  });
  await put('conversation-messages', 'queued', {
    messageId: 'queued',
    conversationId: 'main',
    createdAt: at,
    sourceRef: 'event:handoff',
    text: 'Queued event',
  });
  await put('conversation-messages', 'old', {
    messageId: 'old',
    conversationId: 'unused',
    createdAt: earlier,
    text: 'unrelated message',
  });
  await put('conversation-work', 'queued', {
    view: { messageId: 'queued', conversationId: 'main', runId: 'run', updatedAt: at },
    phase: 'failed',
    request: { token: 'excluded-config' },
  });
  await put('events', hash('irrelevant'), {
    eventId: hash('irrelevant'),
    received: source('irrelevant', earlier),
  });
  for (const scope of [
    { ...context.scope, accountId: 'bob' },
    { ...context.scope, agentId: 'other' },
  ])
    await put(
      'events',
      hash('private-other-scope'),
      { eventId: hash('private-other-scope'), received: source('private-other-scope') },
      { ...context, scope },
    );
  const logPath = join(dir, 'runtime.log');
  const errorLog = `[${at}][ERROR][test][${JSON.stringify({ message: 'token: "[REDACTED]"', detail: 'token=log-credential' })}]\r\n    at retained-stack\n`;
  await writeFile(
    logPath,
    `orphan line\n[${earlier}][INFO][test][old log]\n${errorLog}[2026-11-05T03:30:00.000Z][INFO][test][later log]\n`,
  );
  await recordLocalObservation(storage);
  const before = await storage.transaction(context, (tx) => tx.list('events', { limit: 100 }));
  const exported = await createDiagnosticService({
    storage,
    logPath,
    build: { version: 'test', token: 'synthetic-build-value' },
    decisionProvider: 'synthetic',
  }).export(context, range);
  assert.deepEqual(exported.warningCodes, ['runtime_logs_missing_timestamps']);
  const result = decode(exported);
  assert.deepEqual(
    result.decisions
      .filter((r) => r.collection === 'event_batches')[0]
      .value.result.events.map((e) => e.decision_result.tag),
    ['record', 'do'],
  );
  assert.equal(
    result.executions.find((r) => r.id === 'run' && r.collection === 'conversation-run-details')
      .value.run.status,
    'failed',
  );
  assert.equal(
    result.executions.find((r) => r.collection === 'conversation-messages').value.text,
    'Queued event',
  );
  assert.equal(
    result.executions.find((r) => r.collection === 'conversation-work').value.phase,
    'failed',
  );
  assert.equal(result.executions.find((r) => r.collection === 'conversation-views').id, 'main');
  assert.equal(result.manifest.range.from, '2026-11-05T03:14:00.000Z');
  assert.equal(result.manifest.warnings.length, 1);
  assert.equal(result.files['runtime.log'], errorLog);
  assert.equal(result.manifest.currentBuild.token, 'synthetic-build-value');
  assert.equal(
    result.decisions.find((r) => r.collection === 'event_batches').value.input.routing_rules[0]
      .token,
    'secret-input-credential',
  );
  assert.equal(
    result.executions.find((r) => r.collection === 'conversation-executions').value.credential,
    'ledger-credential',
  );
  assert.doesNotMatch(
    JSON.stringify(result.files),
    /excluded-config|irrelevant|private-other-scope|unrelated|old log|later log|local-model-observation/,
  );
  assert.deepEqual(
    await storage.transaction(context, (tx) => tx.list('events', { limit: 100 })),
    before,
    'export is read-only',
  );
});

async function waitUpload(service, ctx = context) {
  for (let i = 0; i < 1000; i++) {
    const current = service.status(ctx).upload;
    if (current && ['succeeded', 'failed'].includes(current.state)) return current;
    await delay(10);
  }
  throw new Error('Upload did not finish');
}

test('upload failures do not retry or expose signed URLs; the task slot is released', async (t) => {
  const { storage } = await setup(t);
  let attempts = 0;
  const service = createDiagnosticService({
    storage,
    upload: async () => {
      attempts++;
      throw new ApplicationError(
        'unknown_outcome',
        'https://example.invalid/?secret=must-not-leak',
      );
    },
  });
  service.startUpload(context, range);
  const result = await waitUpload(service);
  assert.equal(result.error, 'unknown_outcome');
  assert.equal(attempts, 1);
  assert.doesNotMatch(JSON.stringify(result), /must-not-leak/);
  await service.export(context, range);
});

test('without an upload adapter, feedback cannot start and local export remains available', async (t) => {
  const { storage } = await setup(t);
  const service = createDiagnosticService({ storage });
  assert.throws(() => service.startUpload(context, range), { code: 'unavailable' });
  assert.deepEqual(service.status(context), { available: false, upload: null });
  decode(await service.export(context, range));
});

test('feedback uploads the diagnostic archive with local Prompt capture enabled', async (t) => {
  const { dir, storage, put } = await setup(t);
  const eventId = hash('feedback-event');
  const received = source('feedback-event');
  await put('events', eventId, { eventId, received });
  const run = detail('feedback-run', at, at, eventId);
  await put('conversation-views', 'main', { conversationId: 'main', title: '主聊' });
  await put('conversation-run-details', 'feedback-run', run);
  const logPath = join(dir, 'runtime.log');
  const log = `[${at}][ERROR][test][synthetic feedback log]\n`;
  await writeFile(logPath, log);
  const channels = [
    { connectionId: 'test-connection', pluginId: 'test-channel', state: 'connected', groups: [] },
  ];

  await recordLocalObservation(storage);
  const prompts = storage.stats.prompts;
  const captureId = 'synthetic-local-capture';
  const prompt = { instruction: 'prompt ordinary feedback must never collect' };
  await prompts.settings(context, true);
  await prompts.record(context, 'feedback-run', 'hh_input', () => prompt, undefined, captureId);

  let uploaded;
  const service = createDiagnosticService({
    storage,
    logPath,
    channels: async () => channels,
    upload: async (_context, id, file) => {
      uploaded = await readFile(file.path);
      return { objectKey: 'synthetic/' + id + '.zip' };
    },
  });
  service.startUpload(context, range);
  assert.equal((await waitUpload(service)).state, 'succeeded');
  const files = Object.fromEntries(
    Object.entries(unzipSync(uploaded)).map(([name, data]) => [name, strFromU8(data)]),
  );
  assert.deepEqual(Object.keys(files).sort(), [
    'channels.json',
    'decisions.jsonl',
    'executions.jsonl',
    'manifest.json',
    'runtime.log',
  ]);
  assert.equal(files['runtime.log'], log);
  assert.deepEqual(JSON.parse(files['channels.json']), channels);
  assert.deepEqual(JSON.parse(files['decisions.jsonl']).value.received, received);
  assert.deepEqual(JSON.parse(files['executions.jsonl']).value, run);
  for (const content of Object.values(files)) {
    assert.ok(!content.includes(prompt.instruction));
    assert.doesNotMatch(content, /local-model-observation/);
  }
  assert.deepEqual((await prompts.prompt(context, captureId)).content, prompt);
});

test('large exports batch ledger lookups across storage pages and preserve ZIP record order', async (t) => {
  const { storage, put } = await setup(t);
  await put('conversation-views', 'main', { conversationId: 'main', title: 'Main' });
  const runIds = Array.from({ length: 260 }, (_, i) => 'run-' + String(i + 1).padStart(3, '0'));
  const missing = new Set(['run-064', 'run-065', 'run-250', 'run-260']);
  await storage.transaction(context, async (tx) => {
    for (const id of runIds.slice().reverse()) {
      await tx.put('conversation-run-details', {
        id,
        expectedRevision: null,
        value: detail(id, at, at),
      });
      if (!missing.has(id))
        await tx.put('conversation-executions', {
          id,
          expectedRevision: null,
          value: { runId: id, state: 'failed' },
        });
    }
  });
  await put('conversation-run-details', 'outside-range', detail('outside-range', earlier, earlier));
  await put('conversation-executions', 'outside-range', { runId: 'outside-range' });
  await put(
    'conversation-executions',
    'run-065',
    { runId: 'run-065', state: 'different-account' },
    { ...context, scope: { ...context.scope, accountId: 'bob' }, principalId: 'bob' },
  );

  const ledgerReads = [];
  const service = createDiagnosticService({
    storage: {
      transaction(ctx, read) {
        return storage.transaction(ctx, (tx) =>
          read({
            ...tx,
            async getMany(collection, ids) {
              if (collection === 'conversation-executions') ledgerReads.push([...ids]);
              return tx.getMany(collection, ids);
            },
          }),
        );
      },
    },
  });
  const { executions, manifest } = decode(await service.export(context, range));
  assert.deepEqual(
    ledgerReads.map((ids) => ids.length),
    [64, 64, 64, 64, 4],
  );
  assert.deepEqual(ledgerReads.flat(), runIds);

  const expected = runIds.flatMap((id) => [
    { collection: 'conversation-run-details', id, value: detail(id, at, at) },
    ...(missing.has(id)
      ? []
      : [{ collection: 'conversation-executions', id, value: { runId: id, state: 'failed' } }]),
  ]);
  assert.deepEqual(executions, expected);
  assert.deepEqual(manifest.counts, { decisionRecords: 0, executionRecords: expected.length });
});
