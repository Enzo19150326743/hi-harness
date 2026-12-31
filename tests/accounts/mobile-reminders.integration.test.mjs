import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import {
  createAttentionReadReceipts,
  createMobileReminders,
} from '../../packages/notifications/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

const ctx = {
  scope: { tenantId: 'tenant', accountId: 'owner', agentId: 'assistant' },
  principalId: 'owner',
  requestId: 'test',
  traceId: 'test',
};
const settings = {
  speak: 'normal',
  progress: 'normal',
  todo: 'normal',
  delaySeconds: 15,
  deviceIds: ['primary', 'spare'],
};
const progress = { kind: 'progress', id: 'progress-1' };
async function fixture(t) {
  const storage = await openSqliteStorage({ dataRoot: await testDirectory('hh-mobile-') });
  const calls = [],
    errors = [],
    queues = [];
  let now = 100000;
  const open = (
    prepare = async () =>
      async (...args) => {
        calls.push(args);
      },
    pairedDevices,
    registeredDevices,
  ) => {
    const q = createMobileReminders({
      storage,
      now: () => now,
      pairedDevices,
      registeredDevices,
      onError: (e) => errors.push(e),
      prepare,
    });
    queues.push(q);
    return q;
  };
  t.after(async () => {
    for (const q of queues) await q.close();
    await storage.close();
    assert.deepEqual(errors, []);
  });
  return { storage, calls, open, tick: (ms = 15000) => (now += ms) };
}

test('new reminders default to all paired phones with a 15 second read window', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const phones = ['primary'];
  const q = open(undefined, () => [...phones]);
  // Publishing works without the desktop ever having opened Settings.
  await q.events.onProgressCreated(ctx, progress.id);
  phones.push('spare');
  assert.deepEqual((await q.settings(ctx)).settings, settings);
  tick(14999);
  await q.drain(ctx);
  assert.deepEqual(calls, []);
  tick(1);
  await q.drain(ctx);
  assert.deepEqual(calls[0][1], ['primary']);
  await q.configure(ctx, { ...settings, deviceIds: ['spare'], speak: 'off', todo: 'urgent' });
  await q.close();
  const reopened = open(undefined, () => [...phones]);
  phones.push('third');
  assert.deepEqual((await reopened.settings(ctx)).settings, {
    ...settings,
    deviceIds: ['spare', 'third'],
    speak: 'off',
    todo: 'urgent',
  });
});

test('pairing selects a phone before registration, without queuing old notices or resetting opt-outs', async (t) => {
  const { open, tick, calls } = await fixture(t);
  const addresses = [];
  const q = open(
    undefined,
    () => settings.deviceIds,
    () => addresses,
  );
  assert.deepEqual((await q.settings(ctx)).settings, settings);
  await q.published(ctx, progress);
  await q.configure(ctx, { ...settings, deviceIds: ['primary'] });
  addresses.push(...settings.deviceIds);
  tick();
  await q.drain(ctx);
  assert.deepEqual(calls, []);
  assert.deepEqual((await q.settings(ctx)).settings.deviceIds, ['primary']);
  await q.published(ctx, { ...progress, id: 'next' });
  tick();
  await q.drain(ctx);
  assert.deepEqual(calls[0][1], ['primary']);
});

test('reads before enqueue, during final device checks and after a restart cancel delivery', async (t) => {
  const { open, tick, calls } = await fixture(t);
  const q = open();
  await q.configure(ctx, settings);
  await q.mark(ctx, 'progress', [progress.id]);
  await q.published(ctx, progress);
  await q.published(ctx, { kind: 'todo', id: 'pending' });
  await q.close();
  const next = open(async () => {
    await next.mark(ctx, 'todo', ['pending']);
    return async () => calls.push('unexpected');
  });
  await next.resume(ctx);
  tick();
  await next.drain(ctx);
  assert.deepEqual(calls, []);
});

test('replay, concurrent drain, other scopes and device changes keep at most one dispatch', async (t) => {
  const { open, tick, calls } = await fixture(t);
  const q = open();
  await q.published(ctx, progress);
  await q.configure(ctx, settings);
  await Promise.all([q.published(ctx, progress), q.published(ctx, progress)]);
  await q.configure(ctx, { ...settings, deviceIds: ['primary', 'new'] });
  await q.mark({ ...ctx, scope: { ...ctx.scope, agentId: 'other' } }, 'progress', [progress.id]);
  tick(14999);
  await q.drain(ctx);
  assert.equal(calls.length, 0);
  await q.close();
  const resumed = open();
  tick(1);
  await resumed.resume(ctx);
  await Promise.all([resumed.drain(ctx), resumed.drain(ctx)]);
  await resumed.published(ctx, progress);
  tick();
  await resumed.drain(ctx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), [progress, ['primary']]);
  assert.match(calls[0][2], /^[0-9a-f]{64}$/);
});

test('ordinary replies, agent tasks and completed tasks never enter the reminder queue', async (t) => {
  const { open, tick, calls } = await fixture(t);
  const q = open();
  await q.configure(ctx, settings);
  await q.events.onMessageWritten(ctx, 'chat', 'reply', 'direct_reply');
  await q.events.onTaskCreated(ctx, { worker: 'agent', state: 'open', taskId: 'agent' });
  await q.events.onTaskCreated(ctx, { worker: 'human', state: 'done', taskId: 'done' });
  tick();
  await q.drain(ctx);
  assert.deepEqual(calls, []);
  await q.events.onMessageWritten(ctx, 'chat', 'notice', 'task_followup');
  tick();
  await q.drain(ctx);
  assert.deepEqual(
    calls.map(([notice]) => notice),
    [{ kind: 'speak', id: 'notice', conversationId: 'chat' }],
  );
});

test('speak shares the actual message receipt and urgent to-dos bypass the delay', async (t) => {
  const { storage, open, tick, calls } = await fixture(t);
  const conversations = createConversationService({
    storage,
    runtimeProfileId: 'test',
    authorizeDispatch: async () => {},
  });
  const q = open();
  await q.configure(ctx, { ...settings, todo: 'urgent' });
  const { conversationId } = await conversations.main(ctx);
  const { messageId } = await conversations.appendExternalMessage(ctx, {
    conversationId,
    messageKey: 'notice',
    sourceRef: 'speak:' + conversationId + ':run',
    text: 'Only in the conversation',
  });
  await q.events.onMessageWritten(ctx, conversationId, messageId, 'update');
  await createAttentionReadReceipts(storage).mark(ctx, conversationId, [messageId]);
  const todo = { kind: 'todo', id: 'urgent' };
  await q.events.onTaskCreated(ctx, { worker: 'human', state: 'open', taskId: todo.id });
  await q.drain(ctx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], todo);
  tick();
  await q.drain(ctx);
  assert.equal(calls.length, 1);
  await conversations.close();
});

test('the master switch cancels pending reminders and preserves timing and device choices after restart', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const q = open(undefined, () => settings.deviceIds);
  const choices = {
    ...settings,
    deviceIds: ['primary'],
    speak: 'off',
    todo: 'urgent',
    delaySeconds: 30,
  };
  await q.configure(ctx, choices);
  await q.published(ctx, progress);
  await q.configure(ctx, { ...choices, enabled: false });
  await q.close();
  const resumed = open(undefined, () => settings.deviceIds);
  await resumed.resume(ctx);
  const saved = (await resumed.settings(ctx)).settings;
  assert.deepEqual(saved, { ...choices, enabled: false });
  await resumed.published(ctx, { kind: 'todo', id: 'while-off' });
  await resumed.configure(ctx, { ...saved, enabled: true });
  tick(30000);
  await resumed.drain(ctx);
  assert.deepEqual(calls, []);
  const fresh = { kind: 'todo', id: 'after-enabling' };
  await resumed.published(ctx, fresh);
  await resumed.drain(ctx);
  assert.deepEqual(
    calls.map(([notice, devices]) => [notice, devices]),
    [[fresh, ['primary']]],
  );
});

test('muting an event removes pending work even if enabled again before the deadline', async (t) => {
  const { open, tick, calls } = await fixture(t);
  const q = open();
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  await q.configure(ctx, { ...settings, progress: 'off' });
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  tick();
  await q.drain(ctx);
  assert.equal(calls.length, 0);
});

test('push tracing links requests without revealing credentials and late 410 cannot clear a replacement', async () => {
  const { createPushRegistry } = await import(
    '../../apps/runtime-service/dist/bootstrap/push-registry.js'
  );
  const changes = [],
    events = [],
    requests = [];
  const uploading = Promise.withResolvers(),
    response = Promise.withResolvers();
  const registry = createPushRegistry(
    async (request) => {
      requests.push(request);
      if (requests.length === 1) {
        uploading.resolve();
        return response.promise;
      }
      return 200;
    },
    (stage, fields) => events.push({ stage, ...fields }),
  );
  const { createHash } = await import('node:crypto');
  const handle = 'sample-private-session',
    session = createHash('sha256').update(handle).digest('hex');
  const deviceId = 'private-grant-id';
  let value,
    authorized = true;
  registry.attach(handle, {
    belongsTo: (owner) => owner.principalId === ctx.principalId,
    signer: { publicKey: 'fixture', sign: assert.fail },
    deviceId,
    read: () => value,
    isActive: async () => authorized,
    async save(next) {
      value = next;
      changes.push(next);
    },
  });
  const register = (token) => registry.register(session, deviceId, { token }, ctx);
  const first = 'aa'.repeat(32),
    second = 'bb'.repeat(32);
  await register(first);
  const pending = registry.test(ctx, deviceId);
  await uploading.promise;
  await register(second);
  await register(second);
  assert.deepEqual(registry.registeredDevices(ctx), [deviceId]);
  assert.deepEqual(
    registry.registeredDevices({ ...ctx, scope: { ...ctx.scope, agentId: 'other' } }),
    [],
  );
  response.resolve(410);
  await assert.rejects(pending, { code: 'conflict' });
  assert.equal(changes.length, 2);
  const { traceId } = await registry.test(ctx, deviceId, session);
  assert.equal(requests[1].target.token, second);
  assert.equal(requests[1].traceId, traceId);
  assert.equal(requests[1].source, 'ios_test');
  assert.deepEqual(
    events.filter((event) => event.traceId === traceId).map((e) => e.stage),
    ['dispatch', 'result'],
  );
  for (const secret of [first, second, deviceId, session, handle])
    assert.ok(!JSON.stringify(events).includes(secret));
  authorized = false;
  await assert.rejects(registry.test(ctx, deviceId), { code: 'conflict' });
  authorized = true;
  const dispatch = await registry.prepare(ctx, [deviceId]);
  await registry.forgetSession(session);
  await dispatch(progress, [deviceId], 'c'.repeat(64));
  assert.equal(requests.length, 2);
});

test('Runtime submits to selected devices even when a phone reports muted categories', async () => {
  const { createPushRegistry } = await import(
    '../../apps/runtime-service/dist/bootstrap/push-registry.js'
  );
  const sent = [];
  const registry = createPushRegistry(
    async ({ target, source }) => {
      sent.push([target.token, source]);
      return 200;
    },
    () => {},
  );
  const devices = ['iphone-a', 'iphone-b'];
  const one = {
    v: 2,
    provider: 'apns',
    appId: 'com.hiharness.mobile',
    installationId: '5a4c27cb-7af4-4752-86b6-d2234f77bb33',
    token: 'aaaa',
    kinds: ['speak', 'todo'],
  };
  const two = {
    ...one,
    installationId: '3c3a6dc6-2400-4d24-9aec-02955116650d',
    token: 'bbbb',
    kinds: ['progress'],
  };
  const { createHash } = await import('node:crypto');
  const sessions = devices.map((deviceId, n) => {
    const handle = 's' + n;
    let value;
    registry.attach(handle, {
      belongsTo: (owner) => owner.principalId === ctx.principalId,
      deviceId,
      signer: { publicKey: 'fixture', sign: assert.fail },
      read: () => value,
      async save(next) {
        value = next;
      },
      isActive: async () => true,
    });
    return createHash('sha256').update(handle).digest('hex');
  });
  const update = (n, registration) => registry.register(sessions[n], devices[n], registration, ctx);
  await update(0, one);
  await update(1, two);
  for (const kind of ['speak', 'progress', 'todo']) {
    const dispatch = await registry.prepare(ctx, devices);
    await dispatch({ kind, id: kind, conversationId: 'main' }, devices, 'a'.repeat(64));
  }
  for (const token of [one.token, two.token]) {
    assert.deepEqual(
      sent.filter(([destination]) => destination === token).map(([, source]) => source),
      ['speak', 'progress', 'todo'],
    );
  }
  const late = await registry.prepare(ctx, devices);
  await update(1, { ...two, kinds: [] });
  await late(progress, devices, 'b'.repeat(64));
  assert.equal(sent.length, 8);
  assert.deepEqual(sent.slice(-2).sort(), [
    ['aaaa', 'progress'],
    ['bbbb', 'progress'],
  ]);
  await registry.test(ctx, devices[1]);
  assert.deepEqual(sent.at(-1), ['bbbb', 'mac_test']);
});

test('partial throttling delays only rejected recipients and respects a later read', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const q = open(async () => async (n, devices) => {
    calls.push([n, devices]);
    return { accepted: ['primary'], retry: ['spare'] };
  });
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  tick();
  await q.drain(ctx);
  tick(29999);
  await q.drain(ctx);
  assert.equal(calls.length, 1);
  tick(1);
  await q.drain(ctx);
  assert.deepEqual(calls, [
    [progress, settings.deviceIds],
    [progress, ['spare']],
  ]);
  await q.mark(ctx, 'progress', [progress.id]);
  tick(30000);
  await q.drain(ctx);
  assert.equal(calls.length, 2);
});

test('a sleeping host drops stale pushes and preserves cooldown across restart', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const prepare = async () => async (notice, devices) => {
    calls.push(notice);
    return { accepted: devices, retry: [] };
  };
  const q = open(prepare);
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  tick();
  await q.drain(ctx);
  const later = { kind: 'todo', id: 'later' };
  await q.published(ctx, later);
  await q.close();
  const next = open(prepare);
  tick();
  await next.resume(ctx);
  await next.drain(ctx);
  assert.deepEqual(calls, [progress]);
  tick();
  await next.drain(ctx);
  assert.deepEqual(calls, [progress, later]);
  await next.published(ctx, { kind: 'todo', id: 'stale' });
  tick(301000);
  await next.drain(ctx);
  assert.deepEqual(calls, [progress, later]);
});

test('only due reminders merge, navigation follows unread items in the same grant and scope', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const q = open();
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  const newest = { kind: 'progress', id: 'newest' };
  await q.published(ctx, newest);
  tick(1);
  await q.published(ctx, { kind: 'progress', id: 'too-early' });
  tick(14999);
  await q.drain(ctx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][0], newest);
  const { createHash } = await import('node:crypto');
  const reference = createHash('sha256').update(calls[0][2]).digest('hex');
  const lookup = (device = 'primary', scope = ctx) => q.resolveNotices(scope, device, [reference]);
  assert.deepEqual(await lookup('unknown'), []);
  assert.deepEqual(
    await lookup('primary', { ...ctx, scope: { ...ctx.scope, agentId: 'other' } }),
    [],
  );
  assert.deepEqual(await lookup(), [{ reference, notice: newest, read: false }]);
  await q.mark(ctx, 'progress', [newest.id]);
  assert.deepEqual(await lookup(), [{ reference, notice: progress, read: false }]);
  await q.mark(ctx, 'progress', [progress.id]);
  assert.deepEqual(await lookup(), [{ reference, notice: newest, read: true }]);
  tick(1);
  await q.drain(ctx);
  assert.equal(calls.length, 2);
  tick(7 * 86400_000);
  assert.deepEqual(await lookup(), []);
});

test('automatic retries are bounded and different chats never merge', async (t) => {
  const { open, calls, tick } = await fixture(t);
  const q = open(async () => async (n, devices) => {
    calls.push(n);
    return { accepted: [], retry: devices };
  });
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  tick();
  for (let i = 0; i < 5; i++) {
    await q.drain(ctx);
    tick(30000);
  }
  assert.equal(calls.length, 3);
  const chats = open();
  await q.close();
  for (const id of ['thread-a', 'thread-b'])
    await chats.published(ctx, { kind: 'speak', id, conversationId: id });
  tick();
  await chats.drain(ctx);
  assert.equal(calls.length, 5);
});

test('a read racing a provider response reports only accepted devices and never resends', async (t) => {
  const { storage } = await fixture(t);
  const entered = Promise.withResolvers(),
    response = Promise.withResolvers();
  const receipts = [],
    calls = [];
  let time = 100000;
  const q = createMobileReminders({
    storage,
    now: () => time,
    prepare: async () => async (n, devices, traceId) => {
      calls.push(traceId);
      entered.resolve();
      return response.promise;
    },
    reportRead: async (_ctx, id, devices) => {
      receipts.push([id, devices]);
    },
    onError: assert.fail,
  });
  await q.configure(ctx, settings);
  await q.published(ctx, progress);
  time += 15000;
  const sending = q.drain(ctx);
  await entered.promise;
  await q.mark(ctx, 'progress', [progress.id]);
  assert.deepEqual(receipts, []);
  response.resolve({ accepted: ['primary'], retry: ['spare'] });
  await sending;
  time += 31000;
  await q.drain(ctx);
  await q.close();
  assert.equal(calls.length, 1);
  assert.deepEqual(receipts, [[calls[0], ['primary']]]);
});

test('automatic delivery retries only throttled or unconnected targets, never ambiguous results', async () => {
  const { createPushRegistry } = await import(
    '../../apps/runtime-service/dist/bootstrap/push-registry.js'
  );
  const { createHash } = await import('node:crypto');
  const sent = [];
  const registry = createPushRegistry(
    async ({ target }) => {
      const status = Number(target.token);
      sent.push(status);
      if (status === 504) throw new Error('Response lost');
      return status;
    },
    () => {},
  );
  const devices = ['200', '429', '502', '504', '0', '202'];
  for (const id of devices) {
    let value;
    registry.attach(id, {
      belongsTo: () => true,
      deviceId: id,
      signer: { publicKey: 'fixture', sign: assert.fail },
      isActive: async () => true,
      read: () => value,
      save: async (next) => {
        value = next;
      },
    });
    await registry.register(createHash('sha256').update(id).digest('hex'), id, { token: id }, ctx);
  }
  const deliver = await registry.prepare(ctx, devices);
  const result = await deliver(progress, devices, 'b'.repeat(64));
  assert.deepEqual(result.accepted, ['200']);
  assert.deepEqual(result.retry.sort(), ['0', '429']);
  assert.equal(sent.length, devices.length);
});
