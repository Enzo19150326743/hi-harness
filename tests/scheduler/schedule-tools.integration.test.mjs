import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createEventService } from '../../packages/events/dist/index.js';
import { createSchedulerService } from '../../packages/scheduler/dist/index.js';
import { createScheduleToolService } from '../../packages/tools/dist/index.js';

const context = {
  scope: { tenantId: 'test', accountId: 'owner', agentId: 'default' },
  principalId: 'owner',
  requestId: 'test',
  traceId: 'test',
};
const source = { conversationId: 'main' };
const base = {
  timezone: 'Asia/Shanghai',
  instruction: 'Review the pending approvals',
  missedFirePolicy: 'once',
  source,
};

test('schedule tools manage persisted plans, enforce origin/ownership, and cancel without resurrection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'hh-schedules-'));
  const storage = await openSqliteStorage({ dataRoot: directory });
  t.after(async () => {
    await storage.close();
    await rm(directory, { recursive: true, force: true });
  });
  let now = Date.parse('2026-11-01T00:00:00Z');
  const events = createEventService({ storage });
  const deliveries = [];
  const scheduler = createSchedulerService({
    storage,
    ingest: events.ingest,
    now: () => now,
    resolveSourceTarget: async () => ({ type: 'goal_session', id: 'goal-session' }),
    dispatch: async (_ctx, delivery) => {
      deliveries.push(delivery);
      return 'accepted';
    },
  });
  const tools = createScheduleToolService(scheduler, async (_context, origin) => ({
    conversationId: origin.conversationId,
    goalId: 'goal',
  }));
  const call = {
    name: 'schedules_create',
    callId: 'create',
    runId: 'run',
    origin: { conversationId: 'goal-conversation', runId: 'run' },
    input: {
      rule: { kind: 'interval', seconds: 10 },
      timezone: base.timezone,
      instruction: base.instruction,
      missedFirePolicy: 'skip',
    },
  };
  assert.equal(
    (await tools.invoke(context, { ...call, origin: undefined })).output.error,
    'managed_run_required',
  );
  const created = (await tools.invoke(context, call)).output;
  assert.equal((await tools.invoke(context, call)).output.scheduleId, created.scheduleId);
  assert.equal(created.source.goalId, 'goal');
  assert.deepEqual(created.target, { type: 'goal_session', id: 'goal-session' });
  assert.equal(created.sessionPolicy, 'reuse');
  const other = { ...context, principalId: 'other' };
  await assert.rejects(scheduler.get(other, created.scheduleId), { code: 'not_found' });
  assert.equal((await scheduler.list(other, { limit: 20 })).items.length, 0);
  const updated = await tools.invoke(context, {
    ...call,
    name: 'schedules_update',
    input: {
      scheduleId: created.scheduleId,
      expectedVersion: created.version,
      patch: { instruction: 'Updated reminder' },
    },
  });
  assert.equal(updated.isError, false);
  assert.equal(
    updated.output.missedFirePolicy,
    'skip',
    'an omitted patch field must not apply create defaults',
  );
  await assert.rejects(scheduler.cancel(context, created.scheduleId, created.version), {
    code: 'conflict',
  });
  now += 10_500;
  await scheduler.processDue(context);
  const first = await scheduler.get(context, created.scheduleId);
  assert.equal(deliveries.length, 1, 'ordinary polling latency is not a missed period');
  const paused = await scheduler.update(context, first.scheduleId, first.version, {
    state: 'paused',
  });
  now += 60_000;
  await scheduler.processDue(context);
  assert.equal(deliveries.length, 1);
  const resumed = await scheduler.update(context, paused.scheduleId, paused.version, {
    state: 'active',
  });
  assert.equal(Date.parse(resumed.nextFireAt), now + 10_000);
  const cancelled = await scheduler.cancel(context, resumed.scheduleId, resumed.version);
  now += 60_000;
  await scheduler.processDue(context);
  assert.equal(deliveries.length, 1);
  assert.equal((await events.list(context, { limit: 20 })).items.length, 0);
  await scheduler.delete(context, cancelled.scheduleId, cancelled.version);
  assert.equal((await scheduler.list(context, { state: 'all', limit: 20 })).items.length, 0);
  assert.equal((await tools.invoke(context, call)).output.error, 'conflict');
});

test('explicit schedule retries survive new runs and restart without overwriting edits', async (t) => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hh-retry-'));
  const open = async () => {
    const storage = await openSqliteStorage({ dataRoot });
    const scheduler = createSchedulerService({
      storage,
      ingest: createEventService({ storage }).ingest,
    });
    const tools = createScheduleToolService(scheduler, async (_, origin) => ({
      conversationId: origin.conversationId,
    }));
    return {
      scheduler,
      tools,
      close: async () => {
        await scheduler.close();
        await storage.close();
      },
    };
  };
  let first = await open();
  t.after(async () => {
    await first.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  const input = {
    retryKey: 'release-check/2026-12-18',
    rule: { kind: 'interval', seconds: 86400 },
    timezone: 'UTC',
    instruction: 'Check the release',
  };
  const call = (runId, patch = {}, conversationId = 'main', client = first, ctx = context) =>
    client.tools.invoke(ctx, {
      name: 'schedules_create',
      runId,
      callId: 'call-' + runId,
      origin: { conversationId, runId },
      input: { ...input, ...patch },
    });
  const initial = await call('one');
  assert.equal(initial.isError, false);
  const id = initial.output.scheduleId;
  assert.ok(id);
  assert.equal(Object.hasOwn(initial.output, 'retryKey'), false);
  await first.scheduler.update(context, id, 1, { instruction: 'User edit' });
  await first.close();
  first = await open();
  const retried = await call('two');
  assert.equal(retried.output.scheduleId, id);
  assert.equal(retried.output.instruction, 'User edit');
  assert.equal(retried.output.version, 2);
  for (const change of [
    { instruction: 'Changed' },
    { rule: { kind: 'interval', seconds: 33 } },
    { target: { type: 'decision' } },
  ]) {
    assert.equal((await call('three', change)).output.error, 'conflict');
  }
  assert.equal((await call('bad', { retryKey: '  ' })).output.error, 'invalid_input');
  assert.equal((await call('bad', { retryKey: 'a'.repeat(129) })).output.error, 'invalid_input');
  const ids = [
    id,
    (await call('four', {}, 'other')).output.scheduleId,
    (await call('five', { retryKey: 'new' })).output.scheduleId,
    (await call('six', {}, 'main', first, { ...context, principalId: 'other' })).output.scheduleId,
    (await call('seven', { retryKey: undefined })).output.scheduleId,
    (await call('eight', { retryKey: undefined })).output.scheduleId,
  ];
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  const cancelled = await first.scheduler.cancel(context, id, 2);
  assert.equal((await call('late')).output.state, 'cancelled');
  await first.scheduler.delete(context, id, cancelled.version);
  assert.equal((await call('later')).output.error, 'conflict');
  const other = await open();
  try {
    const race = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        call('race-' + i, { retryKey: 'race' }, 'main', i % 2 ? first : other),
      ),
    );
    assert.ok(
      race.every((r) => !r.isError),
      JSON.stringify(race.map((r) => r.output.error)),
    );
    assert.equal(new Set(race.map((r) => r.output.scheduleId)).size, 1);
  } finally {
    await other.close();
  }
});
