import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { liveDecisionSnapshot } from '../../apps/runtime-service/dist/bootstrap/events/event-routing.js';
import { mainEventFollowup } from '../../apps/runtime-service/dist/bootstrap/events/main-followups.js';
import { compileDecisionContext, compileEventDispatch } from '../../packages/context/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import {
  createMemoryService,
  memorySourceFromEvent,
} from '../../packages/memory/dist/generation.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';

const context = {
  scope: { tenantId: 'local', accountId: 'test', agentId: 'default' },
  principalId: 'user',
  requestId: 'r',
  traceId: 't',
};

async function setup(t) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hh-main-followups-'));
  const storage = await openSqliteStorage({ dataRoot });
  const conversations = createConversationService({
    storage,
    runtimeProfileId: 'test',
    authorizeDispatch: async () => {},
  });
  t.after(async () => {
    await conversations.close();
    await storage.close();
    await rm(dataRoot, { recursive: true, force: true });
  });
  return { storage, conversations, conversation: await conversations.main(context) };
}

function updatePreview({ storage, conversations, conversation }, memory, received) {
  const snapshot = async () => {
    const { routing_rules } = await liveDecisionSnapshot(
      storage,
      conversations,
      context,
      undefined,
      {},
      {
        read: memory.recentFollowupSources,
        events: [received],
      },
    );
    return JSON.parse(routing_rules[0].progress).relatedInputs;
  };
  const turn = {
    conversation,
    eventBatch: {
      batch_id: received.event.request_id,
      events: [
        {
          ...received,
          decision_result: {
            tag: 'do',
            target: { type: 'main_session', id: conversation.conversationId },
          },
        },
      ],
    },
  };
  const prepare = () => mainEventFollowup(memory.recentFollowupSources, context, turn);
  return { snapshot, prepare };
}

test('a past Main question without a saved memory reaches both routing modes and a do turn', async (t) => {
  const { storage, conversations, conversation } = await setup(t);
  const memory = createMemoryService(storage, {
    model: 'fixture',
    contextWindow: 128000,
    generate: async () => ({ output: [] }),
  });
  const { conversationId } = conversation;
  const createdAt = new Date(Date.now() - 3 * 86400000).toISOString();
  const text = 'How does recursive self-improvement (RSI) work?';
  const message = {
    sourceId: 'message:question',
    sourceTime: createdAt,
    receivedAt: createdAt,
    timezone: 'UTC',
    role: 'user',
    origin: 'session',
    preferenceEligible: true,
    text,
  };
  const generated = await memory.generate(context, {
    environment: { now: createdAt, timezone: 'UTC', user: 'Test', goals: [] },
    events: [],
    sessions: [{ conversationId, messages: [message] }],
  });
  assert.equal(generated.created, 0);

  const now = new Date().toISOString();
  const announcement = 'Tomorrow at 16:50: a twenty-minute talk on RSI.';
  const received = {
    event: {
      request_id: 'agenda',
      timestamp: now,
      client: { app: 'messenger', os: 'macos', detail: {} },
      body: { text: announcement },
    },
    receive_timestamp: now,
  };
  const events = [received];
  const followups = { read: memory.recentFollowupSources, events };
  const snapshot = (ctx, options) =>
    liveDecisionSnapshot(storage, conversations, ctx, undefined, {}, options);
  const input = { ...(await snapshot(context, followups)), batch_id: 'agenda', events };
  const target = { type: 'main_session', id: conversationId };
  assert.equal(input.routing_rules.length, 1);
  assert.deepEqual(input.routing_rules[0].target, target);
  const progress = JSON.parse(input.routing_rules[0].progress);
  assert.deepEqual(progress.recentMessages, []);
  assert.deepEqual(progress.relatedInputs, [
    { request_id: 'agenda', createdAt, text, messageId: 'question' },
  ]);
  const dedicated = await compileDecisionContext(input);
  assert.ok(dedicated.questions[0].instructions.includes(text));
  assert.ok((await compileEventDispatch(input, 'events.json', 1)).includes(text));

  const turn = (tag) => ({
    conversation,
    eventBatch: {
      batch_id: 'agenda',
      events: [{ ...received, decision_result: { target, tag } }],
    },
  });
  const result = await mainEventFollowup(memory.recentFollowupSources, context, turn('do'));
  assert.equal(result.query, announcement);
  assert.ok(result.reminder.includes(text));
  assert.ok(result.reminder.includes('"messageId":"question"'));
  assert.equal(
    await mainEventFollowup(memory.recentFollowupSources, context, turn('wait')),
    undefined,
  );

  const other = { ...context, scope: { ...context.scope, agentId: 'other' } };
  assert.ok(!JSON.stringify(await snapshot(other, followups)).includes(text));
  assert.ok(!JSON.stringify(await snapshot(context, undefined)).includes(text));
});

test('a confirmed meeting fact can surface an update without a Main question until removed', async (t) => {
  const { storage, conversations, conversation } = await setup(t);
  const createdAt = new Date(Date.now() - 3 * 86400000).toISOString();
  const text = 'I own the RX42 study. At the planning meeting we still needed an interpreter.';
  const client = {
    app: 'messenger',
    os: 'macos',
    detail: { source_conversation: { app: 'messenger', id: 'study-group', kind: 'group' } },
  };
  const meeting = {
    eventId: 'meeting',
    received: {
      event: { request_id: 'minutes', timestamp: createdAt, client, body: text },
      receive_timestamp: createdAt,
    },
    evaluation: null,
  };
  const goalMeeting = {
    eventId: 'goal-meeting',
    received: {
      event: {
        ...meeting.received.event,
        request_id: 'goal-minutes',
        target: { type: 'goal_session', id: 'research' },
        body: 'RX42 private funding decision belongs to a Goal.',
      },
      receive_timestamp: createdAt,
    },
    evaluation: null,
  };
  // Legacy evidence lacks the target. The original event must still prevent Goal reuse.
  await storage.transaction(
    context,
    (tx) =>
      tx.put('events', { id: goalMeeting.eventId, expectedRevision: null, value: goalMeeting }),
    { stream: 'events' },
  );
  const sources = [meeting, goalMeeting].map((record) => memorySourceFromEvent(record, 'UTC'));
  const memory = createMemoryService(storage, {
    model: 'fixture',
    contextWindow: 128000,
    generate: async () => ({
      output: sources.map(({ sourceId, text }) => ({
        type: 'add',
        memory_type: 'observation',
        title: 'RX42 meeting',
        description: 'Open research dependency',
        content: text,
        confidence: 0.9,
        global: false,
        edit_target: null,
        target: [],
        occur_date: null,
        valid_to: null,
        update_time: createdAt.slice(0, 19).replace('T', ' '),
        evidence: [{ sourceId, quote: text }],
      })),
    }),
  });
  const generated = await memory.generate(context, {
    environment: { now: createdAt, timezone: 'UTC', user: 'Test', goals: [] },
    events: sources,
    sessions: [],
  });
  assert.equal(generated.created, 2);
  const eligible = await memory.recentFollowupSources(context, conversation.conversationId);
  assert.equal(eligible.length, 1);
  const [fact] = eligible;
  assert.equal(fact.sourceId, 'event:meeting');
  assert.ok(fact.memoryId);
  const now = new Date().toISOString();
  const received = {
    event: { request_id: 'update', timestamp: now, client, body: 'RX42 interpreter confirmed.' },
    receive_timestamp: now,
  };
  const { snapshot, prepare } = updatePreview(
    { storage, conversations, conversation },
    memory,
    received,
  );
  assert.deepEqual(await snapshot(), [
    { request_id: 'update', createdAt, text, memoryId: fact.memoryId },
  ]);
  assert.ok((await prepare()).reminder.includes(fact.memoryId));
  await memory.remove(context, fact.memoryId, null);
  assert.equal(await snapshot(), undefined);
  assert.equal(await prepare(), undefined);
});

test('Main reuses only the current personal check, including after its messages leave the cache', async (t) => {
  const { env, memory, send, event } = await projectFixture(t);
  const { conversationId } = env.conversation;
  const scope = 'RX42';
  await send([
    {
      key: 'old',
      text: 'Always compare RX42 conversion across all accounts.',
      scope,
      age: 3 * 86400,
    },
    { key: 'goal', text: 'Check RX42 renewal costs.', scope, age: 3 * 86400, goalId: 'renewals' },
  ]);
  const [{ memoryId }] = await memory.bySource(context, 'message:old');
  const text = 'Compare RX42 conversion for paid accounts only.';
  const [correction] = await send([
    {
      key: 'correction',
      text: 'For RX42 always exclude trials instead.',
      content: text,
      scope,
      edit: memoryId.replaceAll(':', '-') + '.md',
      age: 2 * 86400,
    },
  ]);
  const createdAt = correction.sourceTime;
  const read = memory.recentFollowupSources;
  const expected = [
    { sourceId: correction.sourceId, memoryId, createdAt, text, checkScope: 'RX42' },
  ];
  assert.deepEqual(await read(context, conversationId), expected);
  assert.deepEqual(await read(context, 'other'), []);

  await send(
    Array.from({ length: 40 }, (_, i) => ({
      key: 'other-' + i,
      text: 'Thanks',
      age: 86400,
      skip: true,
    })),
    'other',
  );
  assert.deepEqual(await read(context, conversationId), expected);
  const { snapshot, prepare } = updatePreview(
    env,
    memory,
    event('update', 'RX42 conversion: all 12%, paid 8%, previously 10% and 9% respectively.'),
  );
  assert.deepEqual(await snapshot(), [
    { request_id: 'update', createdAt, text, messageId: 'correction', checkScope: 'RX42' },
  ]);
  const { reminder } = await prepare();
  assert.ok(reminder.includes(text));
  assert.ok(reminder.includes('"messageId":"correction"'));
  assert.ok(reminder.includes('"checkScope":"RX42"'));
  await memory.remove(context, memoryId, null);
  assert.equal(await snapshot(), undefined);
  assert.equal(await prepare(), undefined);
});

async function projectFixture(t) {
  const env = await setup(t);
  const { conversationId } = env.conversation;
  const now = Date.now();
  let operations = [];
  const memory = createMemoryService(env.storage, {
    model: 'fixture',
    contextWindow: 128000,
    generate: async () => ({ output: operations }),
  });
  const send = async (rows, id = conversationId) => {
    const messages = rows.map(({ key, text, age = 3600, goalId }) => {
      const time = new Date(now - age * 1000).toISOString();
      return {
        sourceId: 'message:' + key,
        role: 'user',
        origin: 'session',
        preferenceEligible: true,
        timezone: 'UTC',
        sourceTime: time,
        receivedAt: time,
        text,
        ...(goalId ? { goalId } : {}),
      };
    });
    operations = rows.flatMap(({ scope, edit, skip, content }, i) => {
      if (skip) return [];
      const { sourceId, text, sourceTime } = messages[i];
      return [
        {
          type: edit ? 'edit' : 'add',
          memory_type: 'user',
          title: scope ?? 'Preference',
          check_scope: scope ?? null,
          content: content ?? text,
          description: text,
          global: false,
          confidence: 0.9,
          edit_target: edit ?? null,
          target: edit ? [{ memory_path: edit, type: 'merge', global: false }] : [],
          update_time: sourceTime.slice(0, 19).replace('T', ' '),
          occur_date: null,
          valid_to: null,
          evidence: [{ sourceId, quote: text }],
        },
      ];
    });
    await memory.generate(context, {
      environment: { now: new Date(now).toISOString(), user: 'Test', timezone: 'UTC', goals: [] },
      sessions: [{ conversationId: id, messages }],
      events: [],
    });
    return messages;
  };
  const event = (key, body, patch = {}) => ({
    event: {
      request_id: key,
      timestamp: new Date(now).toISOString(),
      body,
      client: { app: 'chat', os: 'web', detail: {} },
      ...patch,
    },
    receive_timestamp: new Date(now).toISOString(),
  });
  const route = async (events, ctx = context) => {
    const snap = await liveDecisionSnapshot(
      env.storage,
      env.conversations,
      ctx,
      undefined,
      {},
      { events, read: memory.recentFollowupSources },
    );
    const leads = JSON.parse(snap.routing_rules.at(-1).progress).relatedInputs ?? [];
    const input = { ...snap, events, batch_id: 'review' };
    const prompt = (await compileDecisionContext(input)).questions.at(-1).instructions;
    const dispatch = await compileEventDispatch(input, 'batch.jsonl', 1);
    for (const item of leads) {
      assert.ok(prompt.includes(item.text));
      assert.ok(dispatch.includes(item.text));
    }
    return leads;
  };
  return { env, memory, send, event, route };
}

test('Main selects by subject before the check budget and never replays displaced evidence', async (t) => {
  const { env, memory, send, event, route } = await projectFixture(t);
  const scope = 'RX42';
  const earlier = 'Compare RX42 conversion across all accounts every Monday.';
  const correction = 'Compare RX42 conversion across all accounts on Friday instead.';
  const current = 'For RX42 use paid customers only on Friday.';
  await send([{ key: 'old', scope, text: earlier, age: 8000 }]);
  const [{ memoryId }] = await memory.bySource(context, 'message:old');
  const edit = memoryId.replaceAll(':', '-') + '.md';
  await send([{ key: 'better', scope, edit, text: correction, age: 7500 }]);
  await send([{ key: 'final', scope, edit, text: current, age: 7000 }]);
  assert.equal((await memory.get(context, memoryId)).content, current);
  const update = event(
    'metrics',
    'RX42 conversion across all accounts 12%, paid 8%, previously 10% and 9%.',
  );
  const expected = await route([update]);
  assert.deepEqual(
    expected.map((i) => [i.checkScope, i.messageId, i.text]),
    [[scope, 'final', current]],
  );
  await send(
    Array.from({ length: 8 }, (_, i) => ({
      key: 'style' + i,
      text: 'For B' + i + ' always use short headlines.',
    })),
  );
  assert.deepEqual(await route([update]), expected);
  await send(
    Array.from({ length: 12 }, (_, i) => ({
      key: 'project' + i,
      scope: 'PP' + i,
      text: 'When checking PP' + i + ' use only local sales.',
    })),
  );
  assert.deepEqual(await route([update]), expected);
  assert.deepEqual(await route([event('lookalike', 'RX420 conversion across all accounts')]), []);
  assert.deepEqual(
    await route([event('noise', 'Weather', { context: 'RX42 conversion across all accounts' })]),
    [],
  );
  assert.deepEqual(
    await route([event('preview', update.event.body, { decision_preview: { body: 'Weather' } })]),
    [],
  );
  assert.deepEqual(
    await route([update], { ...context, scope: { ...context.scope, agentId: 'other' } }),
    [],
  );
  assert.deepEqual(
    await route([update], { ...context, scope: { ...context.scope, accountId: 'other' } }),
    [],
  );
  const { prepare } = updatePreview(env, memory, update);
  const { reminder } = await prepare();
  assert.ok(reminder.includes(current));
  assert.ok(!reminder.includes(earlier) && !reminder.includes(correction));
  await send(
    Array.from({ length: 40 }, (_, i) => ({
      key: 'thanks' + i,
      text: 'Thanks',
      skip: true,
      age: 60,
    })),
  );
  assert.deepEqual(await route([update]), expected);
  await memory.remove(context, memoryId, null);
  assert.deepEqual(await route([update]), []);
  assert.equal(await prepare(), undefined);
});

test('mixed-language batches bind a check to the event carrying its literal subject', async (t) => {
  const { env, memory, send, event, route } = await projectFixture(t);
  const plan = '星湾项目每次比价都要计入首年服务费。';
  const variant = 'For NN77 count only returning users.';
  await send([
    { key: 'cn', text: plan, scope: '星湾项目' },
    { key: 'code', text: 'For DX99-2 check paid subscribers.', scope: 'DX99-2' },
    { key: 'nested-code', text: 'For AX17-WEB-9 check paid subscribers.', scope: 'AX17-WEB-9' },
    { key: 'en', text: variant, scope: 'NN77' },
    { key: 'expired', text: 'Compare XY55 approved receipts.', scope: 'XY55', age: 15 * 86400 },
    { key: 'goal', text: 'Review ZZ99 deposits.', scope: 'ZZ99', goalId: 'private' },
    { key: 'question', text: 'When is the LZ88 review?', skip: true },
  ]);
  await send([{ key: 'other', text: 'Assess AA66 failing checks.', scope: 'AA66' }], 'other');
  await send(
    Array.from({ length: 10 }, (_, i) => ({
      key: 'check' + i,
      text: '供应商' + i + '分析报价需计入保修费。',
      scope: '供应商' + i,
    })),
  );
  const c = event('quote', { body: '本周星湾项目比价，报价金额需计入首年服务费。' });
  const e = event('report', 'ｎｎ７７ returning users down 8%.');
  const noise = [
    event('older', 'XY55 approved receipts'),
    event('other', 'AA66 failing checks'),
    event('goal', 'ZZ99 deposits'),
    event('meta', { 星湾项目: '无关' }),
    event('longer', 'DX99-20 paid subscribers have doubled.'),
    event('longer-nested', 'AX17-WEB-90 paid subscribers have doubled.'),
    event('similar', '星港项目比价，报价金额需计入首年服务费。'),
    event('future', 'NN77 returning users', {
      timestamp: new Date(Date.now() - 86400000).toISOString(),
    }),
  ];
  assert.deepEqual(await route(noise), []);
  assert.deepEqual(
    (await route([...noise, event('value', 'Report:ＤＸ９９－２:12% paid subscribers')])).map(
      (i) => [i.request_id, i.messageId],
    ),
    [['value', 'code']],
  );
  assert.deepEqual(
    (await route([...noise, event('nested', 'report:AX17-WEB-9:12% paid subscribers')])).map(
      (i) => [i.request_id, i.messageId],
    ),
    [['nested', 'nested-code']],
  );
  assert.deepEqual(
    (await route([event('question', 'LZ88 review is tomorrow.')])).map((i) => i.messageId),
    ['question'],
  );
  for (const events of [
    [...noise, c, e],
    [e, c, ...noise],
  ]) {
    const leads = await route(events);
    assert.deepEqual(leads.map((i) => [i.request_id, i.checkScope, i.messageId]).sort(), [
      ['quote', '星湾项目', 'cn'],
      ['report', 'NN77', 'en'],
    ]);
    const followup = await mainEventFollowup(memory.recentFollowupSources, context, {
      conversation: env.conversation,
      eventBatch: {
        batch_id: 'mixed',
        events: events.map((item) => ({
          ...item,
          decision_result: {
            tag: item === e ? 'wait' : 'do',
            target: { type: 'main_session', id: env.conversation.conversationId },
          },
        })),
      },
    });
    assert.equal(followup.query, c.event.body.body);
    assert.ok(followup.reminder.includes(plan));
    assert.ok(!followup.reminder.includes(variant));
  }
});
