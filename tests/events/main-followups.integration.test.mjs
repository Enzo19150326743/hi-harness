import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createConversationEventReceiver,
  liveDecisionSnapshot,
} from '../../apps/runtime-service/dist/bootstrap/events/event-routing.js';
import {
  batchGroup,
  eventGroup,
  quotedReplies,
} from '../../apps/runtime-service/dist/bootstrap/events/followup-group.js';
import { mainEventFollowup } from '../../apps/runtime-service/dist/bootstrap/events/main-followups.js';
import { compileDecisionContext, compileEventDispatch } from '../../packages/context/dist/index.js';
import { createConversationService } from '../../packages/conversations/dist/index.js';
import {
  createMemoryService,
  createMemoryGenerationProjection,
  memoryGenerationPrompt,
  memorySourceFromEvent,
} from '../../packages/memory/dist/generation.js';
import { openSqliteStorage } from '../../plugins/storage/sqlite/dist/index.js';
import { createDebugExecution, debugContext } from '../../packages/conversations/dist/debug.js';
import {
  createEventDecisionService,
  createEventService,
} from '../../packages/events/dist/index.js';
import { createUnifiedOutput } from '../../apps/runtime-service/dist/bootstrap/conversations/unified-output.js';
import { createPromptService } from '../../packages/prompts/dist/index.js';

const context = {
  scope: { tenantId: 'local', accountId: 'test', agentId: 'default' },
  principalId: 'user',
  requestId: 'r',
  traceId: 't',
};

async function setup(t, active = false) {
  const dataRoot = await mkdtemp(join(tmpdir(), 'hh-main-followups-'));
  const storage = await openSqliteStorage({ dataRoot });
  const conversations = createConversationService({
    storage,
    runtimeProfileId: 'test',
    ...(active && {
      execution: {
        ...createDebugExecution(storage, 60000),
        canSteerCurrent: async () => true,
        steer: async () => ({ status: 'accepted' }),
      },
      context: debugContext,
    }),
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

async function quoteSecondDelivery(
  { storage, conversations, conversation },
  incoming,
  text,
  expired = false,
) {
  const { conversationId } = conversation;
  const receiver = createConversationEventReceiver(storage, conversations);
  const events = createEventService({
    storage,
    receiver,
    mergeWindowMs: async () => 0,
    snapshot: async () => liveDecisionSnapshot(storage, conversations, context),
    decision: createEventDecisionService({
      async evaluate({ questions }, _, capture) {
        await capture('{}');
        return { [questions[0].id]: 'do' };
      },
    }),
  });
  const deliver = async (id, group) => {
    const { eventId } = await events.ingest(context, incoming(id, group).event);
    await events.processPending(context);
    await events.processDeliveries(context);
    return eventId;
  };
  const firstId = await deliver('first', 'b');
  let runId;
  for (let i = 0; i < 200 && !runId; i++) {
    await delay(10);
    runId = (await conversations.eventDeliveryAdmission(context, conversationId)).runId;
  }
  assert.ok(runId);
  const id = await deliver('second', 'a');
  const history = async () =>
    (await conversations.history(context, conversationId, { afterSeq: 0, limit: 20 })).items;
  const [first, second] = await history();
  assert.equal(second.steering.runId, runId);
  assert.equal(second.steering.receipt.status, 'accepted');
  const outputs = createUnifiedOutput({
    storage,
    conversations,
    scheduler: () => undefined,
    runtimes: { nativeInferenceModels: async () => [] },
    reviewModelPriority: ['fixture'],
    models: {
      inferenceModelCatalogs: () => [
        Promise.resolve([{ id: 'fixture', configurationId: 'fixture' }]),
      ],
      complete: async (_ctx, { prompt }) =>
        JSON.stringify(
          prompt.includes('independent')
            ? { independent: true }
            : { decision: 'inapp', reason: 'Update', category: 'other' },
        ),
    },
  });
  try {
    const origin = {
      conversationId,
      runId,
      trigger: { kind: 'event', sourceId: first.sourceRef.slice(6), summary: first.text },
    };
    const actions = [
      {
        id: 'old',
        action: 'answer',
        text: 'Old bid',
        recheck: {
          method: 'source_message_replies',
          sourceApp: 'chat',
          messageId: 'old',
          eventId: firstId,
        },
        latestUsefulAt: '2020-01-01T00:00:00Z',
      },
      { id: 'current', action: 'deliver', text: 'Renewal report' },
    ];
    await outputs.request(
      context,
      {
        reason: 'update',
        ...(expired ? { actions } : { itemRef: { type: 'event', id } }),
        content: {
          type: 'text',
          text: expired ? actions.map((a) => a.text).join('\n\n') : 'Renewal report',
        },
      },
      { origin, callId: 'report' },
    );
    for (let i = 0; i < 200 && !outputs.isIdle(); i++) await delay(10);
    assert.ok(outputs.isIdle());
  } finally {
    await outputs.close();
  }
  const speak = (await history()).find((m) => m.sourceRef?.startsWith('speak:'));
  assert.equal(speak.text, 'Renewal report');
  assert.equal(
    speak.eventDeliveryId,
    expired ? undefined : second.sourceRef.slice('event:'.length),
  );
  const quote = {
    mode: 'message',
    messageId: speak.messageId,
    role: 'assistant',
    text: speak.text,
    createdAt: speak.createdAt,
  };
  const rendered = await createPromptService().render({
    id: 'conversation.message-quote',
    version: '1.1.0',
    variables: { quote: JSON.stringify(quote), message: text },
  });
  const { message } = await conversations.send(context, {
    conversationId,
    clientMessageId: 'criterion',
    quote,
    text: rendered.text,
    displayText: text,
  });
  return (await quotedReplies(storage, context, conversation, [message])).get(message.messageId);
}

function groupEvent(conversationId) {
  return (key, room = 'a', connection = 'work', kind = 'group') => {
    const event = {
      request_id: key,
      timestamp: new Date().toISOString(),
      client: {
        app: 'chat',
        os: 'service',
        detail: {
          connection_id: connection,
          plugin_id: 'im',
          source_conversation_id: room,
          source_conversation: { app: 'chat', kind, id: room, title: 'Same name' },
        },
      },
      body: 'RX42 renewal conversion rose in ' + key,
    };
    return {
      event,
      receive_timestamp: event.timestamp,
      decision_result: { tag: 'do', target: { type: 'main_session', id: conversationId } },
    };
  };
}

test('an expired action cannot attribute the remaining unreferenced paragraph to the first delivery', async (t) => {
  const env = await setup(t, true);
  const incoming = groupEvent(env.conversation.conversationId);
  const reply = await quoteSecondDelivery(env, incoming, 'Only here, check RX42 renewals.', true);
  assert.equal(reply.followupGroup, null);
});

async function groupFixture(t, active = false) {
  const env = await setup(t, active);
  const { conversationId } = env.conversation;
  const incoming = groupEvent(conversationId);
  const group = eventGroup(incoming('original').event);
  const text = 'Only in this group, compare RX42 renewal conversion for paying accounts.';
  const reply = active
    ? await quoteSecondDelivery(env, incoming, text)
    : { text, followupGroup: group };
  let output;
  const memory = createMemoryService(env.storage, {
    model: 'fixture',
    contextWindow: 128000,
    async generate(_ctx, input) {
      const prompt = memoryGenerationPrompt(input);
      assert.ok(!prompt.includes(group));
      if (output[0].check_source?.kind === 'quoted_group')
        assert.match(prompt, /"quoted_update":"group"/);
      return { output };
    },
  });
  async function write(step, content, confidence, prior, relation, condition = null) {
    const time = new Date(Date.now() - (4 - step) * 60000).toISOString();
    const sourceId = 'message:' + step;
    const message = {
      sourceId,
      role: 'user',
      origin: 'session',
      preferenceEligible: true,
      text: content,
      sourceTime: time,
      receivedAt: time,
      timezone: 'UTC',
      followupOwner: context.principalId,
      ...(!prior ? reply : {}),
    };
    const path = prior && prior.memoryId.replaceAll(':', '-') + '.md';
    output = [
      {
        type: relation === 'merge' ? 'edit' : 'add',
        memory_type: 'user',
        title: 'Renewals',
        description: content,
        content,
        confidence,
        check_scope: 'RX42',
        check_source: prior ? condition : { kind: 'quoted_group', quote: 'Only in this group' },
        global: false,
        edit_target: relation === 'merge' ? path : null,
        target: prior ? [{ memory_path: path, type: relation, global: false }] : [],
        occur_date: null,
        valid_to: null,
        update_time: time.slice(0, 19).replace('T', ' '),
        evidence: [{ sourceId, quote: content }],
      },
    ];
    await memory.generate(context, {
      environment: { now: time, timezone: 'UTC', user: 'Test', goals: [] },
      events: [],
      sessions: [{ conversationId, messages: [message] }],
    });
    const check = (await memory.bySource(context, sourceId)).find(
      (doc) => doc.checkScope === 'RX42',
    );
    return memory.get(context, check.memoryId);
  }
  const doc = await write(1, text, 0.9);
  // A keyword hit for a different lead must not reintroduce a restricted rule.
  const projection = createMemoryGenerationProjection(env.storage, {});
  const visible = (check, events, principal = context) =>
    projection.filterForConversation(
      principal,
      [
        {
          memoryId: 'generated:' + check.memoryId,
          source: { version: String(check.revision) },
          content: check.content,
        },
      ],
      env.conversation,
      events && { eventGroup: batchGroup({ batch_id: 'batch', events }, conversationId) },
    );
  return { env, incoming, group, memory, write, doc, visible };
}

test('a quoted output follows its second event delivery in both routing passes', async (t) => {
  const { env, incoming, group, memory, doc, visible } = await groupFixture(t, true);
  const { storage, conversations, conversation } = env;
  const right = incoming('right');
  right.event.client.detail.source_conversation.title = 'Renamed';
  const wrong = [
    incoming('same-title', 'b'),
    incoming('personal', 'a', 'personal'),
    incoming('private', 'a', 'work', 'direct'),
    incoming('other-plugin'),
    incoming('inconsistent'),
    incoming('unknown'),
  ];
  wrong[3].event.client.detail.plugin_id = 'other';
  wrong[4].event.client.detail.source_conversation.connectionId = 'another';
  wrong[5].event.client.detail = {};
  const read = memory.recentFollowupSources;
  for (const events of [wrong, [...wrong, right], [right, ...wrong]]) {
    const snap = await liveDecisionSnapshot(
      storage,
      conversations,
      context,
      undefined,
      {},
      { read, events },
    );
    const hits = JSON.parse(snap.routing_rules.at(-1).progress).relatedInputs ?? [];
    const followup = await mainEventFollowup(read, context, {
      conversation,
      eventBatch: { batch_id: 'batch', events },
    });
    assert.deepEqual(
      hits.map((h) => h.request_id),
      events.includes(right) ? ['right'] : [],
    );
    assert.equal(followup?.query, events.includes(right) ? right.event.body : undefined);
    assert.ok(!JSON.stringify(hits).includes(group));
  }
  assert.equal((await visible(doc, [right])).length, 1);
  assert.deepEqual(await visible(doc, wrong), []);
  assert.deepEqual(await visible(doc, [right, ...wrong]), []);
  assert.equal((await visible(doc)).length, 1);
  await memory.remove(context, doc.memoryId, doc.revision);
  assert.deepEqual(await visible(doc, [right]), []);
  assert.equal(
    await updatePreview({ storage, conversations, conversation }, memory, right).prepare(),
    undefined,
  );
});

test('all groups does not include another principal in the same account', async (t) => {
  const { incoming, doc, write, visible } = await groupFixture(t);
  const shared = await write(2, 'Use RX42 active accounts in all groups.', 0.9, doc, 'merge', {
    kind: 'all_groups',
    quote: 'all groups',
  });
  assert.equal(shared.checkGroup, 'all_groups');
  const other = incoming('other', 'b');
  assert.equal((await visible(shared, [other])).length, 1);
  assert.deepEqual(await visible(shared, [other], { ...context, principalId: 'other' }), []);
});

test('a tentative conflict stays in the quoted group after confirmation', async (t) => {
  const { env, incoming, group, memory, doc, write, visible } = await groupFixture(t);
  const correction = await write(2, 'Use RX42 active accounts instead.', 0.6, doc, 'conflict');
  const previous = await memory.get(context, doc.memoryId);
  assert.equal(previous.confidence.toFixed(2), '0.36');
  assert.equal(previous.checkScope, undefined);
  assert.deepEqual(await visible(previous, [incoming('same-room')]), []);
  assert.equal((await visible(previous)).length, 1);
  assert.equal(correction.checkGroup, group);
  const right = incoming('right');
  const other = incoming('other', 'b');
  const direct = incoming('private', 'a', 'work', 'direct');
  assert.equal((await visible(correction, [right])).length, 1);
  assert.deepEqual(await visible(correction, [other]), []);
  assert.deepEqual(await visible(correction, [direct]), []);
  const confirmed = await write(
    3,
    'Compare RX42 renewal conversion for active accounts.',
    0.9,
    correction,
    'merge',
  );
  assert.equal(confirmed.memoryId, correction.memoryId);
  for (const event of [right, other, direct]) {
    const { snapshot, prepare } = updatePreview(env, memory, event);
    assert.deepEqual(
      ((await snapshot()) ?? []).map((hit) => hit.text),
      event === right ? [confirmed.content] : [],
    );
    assert.equal((await prepare())?.query, event === right ? right.event.body : undefined);
  }
});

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
  const env = await setup(t);
  const { conversationId } = env.conversation;
  const now = new Date().toISOString();
  const past = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const message = (id, text, sourceTime) => ({
    sourceId: 'message:' + id,
    sourceTime,
    receivedAt: sourceTime,
    timezone: 'UTC',
    role: 'user',
    origin: 'session',
    preferenceEligible: true,
    text,
  });
  const check = ({ sourceId, text, sourceTime }, content, edit_target = null) => ({
    type: edit_target ? 'edit' : 'add',
    memory_type: 'user',
    check_scope: 'RX42',
    title: 'RX42 conversion',
    description: 'How to compare RX42 cohorts',
    content,
    confidence: 0.9,
    global: false,
    edit_target,
    target: edit_target ? [{ memory_path: edit_target, type: 'merge', global: false }] : [],
    occur_date: null,
    valid_to: null,
    update_time: sourceTime.slice(0, 19).replace('T', ' '),
    evidence: [{ sourceId, quote: text }],
  });
  let output;
  const memory = createMemoryService(env.storage, {
    model: 'fixture',
    contextWindow: 128000,
    generate: async () => ({ output }),
  });
  const generate = (messages, operations, id = conversationId) => {
    output = operations;
    return memory.generate(context, {
      environment: { now, timezone: 'UTC', user: 'Test', goals: [] },
      events: [],
      sessions: [{ conversationId: id, messages }],
    });
  };

  const old = message('old', 'Always compare RX42 conversion across all accounts.', past(3));
  const goal = { ...message('goal', 'Check RX42 renewal costs.', past(3)), goalId: 'renewals' };
  await generate([old, goal], [check(old, old.text), check(goal, goal.text)]);
  const [{ memoryId }] = await memory.bySource(context, old.sourceId);
  const createdAt = past(2);
  const correction = message('correction', 'For RX42 always exclude trials instead.', createdAt);
  const text = 'Compare RX42 conversion for paid accounts only.';
  await generate([correction], [check(correction, text, memoryId.replaceAll(':', '-') + '.md')]);
  const read = memory.recentFollowupSources;
  const expected = [
    { sourceId: correction.sourceId, memoryId, createdAt, text, checkScope: 'RX42' },
  ];
  assert.deepEqual(await read(context, conversationId), expected);
  assert.deepEqual(await read(context, 'other'), []);

  const filler = Array.from({ length: 40 }, (_, i) => message('other-' + i, 'Thanks', past(1)));
  await generate(filler, [], 'other');
  assert.deepEqual(await read(context, conversationId), expected);
  const { snapshot, prepare } = updatePreview(env, memory, {
    event: {
      request_id: 'update',
      timestamp: now,
      client: { app: 'messenger', os: 'macos', detail: {} },
      body: 'RX42 conversion: all 12%, paid 8%, previously 10% and 9% respectively.',
    },
    receive_timestamp: now,
  });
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
