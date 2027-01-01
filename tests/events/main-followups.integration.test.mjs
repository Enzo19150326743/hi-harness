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
  recallGroup,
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
  const visible = (check, events, principal = context, options) =>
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
      options ??
        (events && { eventGroup: batchGroup({ batch_id: 'batch', events }, conversationId) }),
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

test('legacy all-groups rules with no Main owner stay available only for manual lookup', async (t) => {
  const { env, incoming, memory, doc, visible } = await groupFixture(t);
  await env.storage.transaction(context, async (tx) => {
    const row = await tx.get('memory-documents', doc.memoryId);
    const value = {
      ...row.value,
      checkGroup: 'all_groups',
      sources: row.value.sources.map(({ followupOwner, followupGroup, ...source }) => source),
    };
    await tx.put('memory-documents', { id: doc.memoryId, expectedRevision: row.revision, value });
  });
  const legacy = await memory.get(context, doc.memoryId);
  const right = incoming('right');
  assert.equal((await visible(legacy)).length, 1);
  for (const who of [context, { ...context, principalId: 'other' }])
    assert.deepEqual(await visible(legacy, [right], who), []);
  assert.equal(await updatePreview(env, memory, right).prepare(), undefined);
});

test('automated Goal reports never use a lookup-only event ID as a source binding', async (t) => {
  const { env, memory, doc, write, visible } = await groupFixture(t);
  const verify = async (check) => {
    assert.equal((await visible(check)).length, 1);
    for (const goalEventId of ['verified-id', undefined]) {
      const options = await recallGroup(env.storage, context, {
        conversation: env.conversation,
        trigger: { role: 'system', origin: 'session', sourceRef: 'goal:renewals', goalEventId },
      });
      assert.deepEqual(await visible(check, undefined, context, options), []);
    }
  };
  await verify(doc);
  const correction = await write(2, 'Use RX42 active accounts instead.', 0.6, doc, 'conflict');
  const previous = await memory.get(context, doc.memoryId);
  assert.equal(previous.confidence.toFixed(2), '0.36');
  await verify(previous);
  const unresolved = await write(3, 'Count RX42 seats in that group.', 0.9, correction, 'merge', {
    kind: 'unresolved',
    quote: 'that group',
  });
  assert.equal(unresolved.checkGroup, null);
  await verify(unresolved);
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
    const messages = rows.map(({ key, text, age = 3600, goalId, binding }) => {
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
        ...(binding && { followupOwner: context.principalId }),
        ...(binding && binding !== 'all_groups' && { followupGroup: binding }),
      };
    });
    operations = rows.flatMap(({ scope, edit, skip, content, binding }, i) => {
      if (skip) return [];
      const { sourceId, text, sourceTime } = messages[i];
      return [
        {
          type: edit ? 'edit' : 'add',
          memory_type: 'user',
          title: scope ?? 'Preference',
          check_scope: scope ?? null,
          ...(binding && {
            check_source: {
              kind:
                binding === 'all_groups'
                  ? binding
                  : binding.includes(':')
                    ? 'quoted_resource'
                    : 'quoted_group',
              quote: binding === 'all_groups' ? 'all groups' : 'Only here',
            },
          }),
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

test('shorter project codes cannot spend the eight slots for an underscore variant', async (t) => {
  const { send, event, route } = await projectFixture(t);
  await send([{ key: 'variant', text: 'Check RX42_trial budget.', scope: 'RX42_trial' }]);
  await send(
    Array.from({ length: 8 }, (_, i) => ({
      key: 'short-' + i,
      text: 'Check RX42 budget item ' + i,
      scope: 'RX42',
      age: 60,
    })),
  );
  const hits = await route([event('trial', 'RX42_trial budget changed')]);
  assert.deepEqual(
    hits.map((h) => h.messageId),
    ['variant'],
  );
});

test('a direct message cannot spend all-groups slots in a mixed batch', async (t) => {
  const { env, send, route } = await projectFixture(t);
  const rule = (scope, age) => ({
    key: scope,
    text: 'Check ' + scope + ' in all groups.',
    scope,
    age,
    binding: 'all_groups',
  });
  await send([rule('RX42', 300)]);
  const noise = Array.from({ length: 8 }, (_, i) => rule('YY9' + i, 60));
  await send(noise);
  const incoming = groupEvent(env.conversation.conversationId);
  const dm = incoming('private', 'a', 'work', 'direct');
  dm.event.body = noise.map((n) => n.scope).join(' ');
  const room = incoming('room');
  assert.deepEqual(
    (await route([dm, room])).map((h) => h.messageId),
    ['RX42'],
  );
});

test('compound codes match inside report punctuation across routing and keyword recall', async (t) => {
  const { env, memory, send, event, route } = await projectFixture(t);
  const conversation = env.conversation;
  const incoming = groupEvent(conversation.conversationId);
  const update = incoming('report');
  const binding = eventGroup(update.event);
  const projection = createMemoryGenerationProjection(env.storage, {});
  for (const scope of ['NX-71N', 'DX99-2']) {
    const body = 'report:' + scope + ':12%';
    const key = 'local-' + scope;
    await send([{ key, scope, text: 'Compare ' + scope + ' totals.' }]);
    assert.deepEqual(
      (await route([event('local', body)])).map((h) => h.messageId),
      [key],
    );
    const room = 'room-' + scope;
    await send(
      [{ key: room, scope, binding, text: 'Only here, compare ' + scope + ' totals.' }],
      'other-main',
    );
    update.event.body = body;
    assert.ok((await route([update])).some((h) => h.messageId === room));
    const [saved] = await memory.bySource(context, 'message:' + room);
    const doc = await memory.get(context, saved.memoryId);
    const item = {
      memoryId: 'generated:' + doc.memoryId,
      source: { version: String(doc.revision) },
      content: doc.content,
    };
    for (const suffix of ['', '_trial', '0']) {
      update.event.body = 'report:' + scope + suffix + ':12%';
      const options = await recallGroup(env.storage, context, {
        conversation,
        trigger: { role: 'system' },
        eventBatch: { batch_id: 'report', events: [update] },
      });
      const hits = await projection.filterForConversation(context, [item], conversation, options);
      assert.equal(hits.length, suffix ? 0 : 1);
    }
  }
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

for (const kind of ['group', 'document', 'mail_thread', 'mail']) {
  test(
    'an unchanged criterion follows the new ' + kind + ' after a source-only edit',
    async (t) => {
      const { env, memory, send, event, route } = await projectFixture(t);
      const update = (id) =>
        event(id, kind === 'group' ? 'RX42 report' : 'Updated', {
          client: {
            app: 'office',
            os: 'web',
            detail: {
              plugin_id: 'inbox',
              connection_id: 'work',
              ...(kind === 'group'
                ? {
                    source_conversation_id: id,
                    source_conversation: { id, kind, app: 'office', title: 'Reports' },
                  }
                : { source_resource: { kind, id } }),
            },
          },
        });
      const a = update('old');
      const b = update('new');
      const text = 'Only here, check RX42 renewals for extra fees.';
      const scope = 'RX42';
      await send([{ key: 'initial', text, scope, age: 4000, binding: eventGroup(a.event) }]);
      const [{ memoryId }] = await memory.bySource(context, 'message:initial');
      const selected = async () =>
        (await route([a, b])).map(({ request_id, messageId }) => [request_id, messageId]);
      assert.deepEqual(await selected(), [['old', 'initial']]);
      const before = await memory.get(context, memoryId);
      // Editing only the display name must not retire the original instruction.
      const title = 'Purchasing reviews';
      const renamed = await memory.update(context, memoryId, before.revision, {
        title,
        content: before.content,
      });
      assert.deepEqual(await selected(), [['old', 'initial']]);
      assert.equal(renamed.confidence, before.confidence);
      const target = eventGroup(b.event);
      await send([
        {
          key: 'moved',
          text,
          scope,
          edit: memoryId.replaceAll(':', '-') + '.md',
          age: 3000,
          binding: target,
        },
      ]);
      const current = await memory.get(context, memoryId);
      assert.equal(current.content, text);
      assert.equal(current.checkGroup, target);
      assert.deepEqual(await selected(), [['new', 'moved']]);
      assert.deepEqual(await route([a]), []);
      const other = { ...env, conversation: { ...env.conversation, conversationId: 'new-main' } };
      assert.equal(await updatePreview(other, memory, a).prepare(), undefined);
      const reminder = (await updatePreview(other, memory, b).prepare())?.reminder;
      assert.ok(reminder?.includes(text));
      assert.ok(!reminder.includes(target));
      assert.equal(current.title, title);
      // A material user edit cannot be turned back into an automatic check by renaming it.
      const edited = await memory.update(context, memoryId, current.revision, {
        content: 'Review the contract manually.',
      });
      assert.equal(edited.origin, 'user');
      await memory.update(context, memoryId, edited.revision, { title: 'Another title' });
      assert.deepEqual(await selected(), []);
      assert.equal(await updatePreview(other, memory, b).prepare(), undefined);
    },
  );
}

test('a subject in one room cannot spend another room’s shortlist before ranking', async (t) => {
  const { env, memory, event, route, send } = await projectFixture(t);
  const room = (id, body) =>
    event(id, body, {
      client: {
        app: 'im',
        os: 'web',
        detail: {
          plugin_id: 'im',
          connection_id: 'work',
          source_conversation_id: id,
          source_conversation: { id, kind: 'group', app: 'im', title: 'Renewals' },
        },
      },
    });
  const old = room('old', 'LY97 renewals');
  const current = room('current', 'RX42 renewals');
  const binding = eventGroup(current.event);
  const scope = 'RX42';
  const text = 'Only here, compare RX42 renewals by paid seats.';
  await send([{ key: 'anchor', scope, text, binding }]);
  const [anchor] = await memory.bySource(context, 'message:anchor');
  const now = Date.now();
  await env.storage.transaction(context, async (tx) => {
    // Exceed the bounded fallback in each partition. The other room mentions LY97, not RX42.
    for (let i = 0; i < 600; i++) {
      const id = 'later-' + i;
      const detail =
        i < 150
          ? { checkGroup: eventGroup(old.event) }
          : i < 300
            ? { validTo: new Date(now - 1000).toISOString() }
            : { checkScope: i < 450 ? 'MX' + i : 'Other project ' + i };
      await tx.put('memory-documents', {
        id,
        expectedRevision: null,
        value: {
          ...anchor,
          memoryId: id,
          createdAt: new Date(now + i + 1).toISOString(),
          ...detail,
        },
      });
    }
  });
  for (const batch of [
    [old, current],
    [current, old],
  ]) {
    assert.deepEqual(
      (await route(batch)).map((h) => [h.request_id, h.messageId]),
      [['current', 'anchor']],
    );
  }
});
