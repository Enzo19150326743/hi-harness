import assert from 'node:assert/strict';
import test from 'node:test';
import { eventIdFromRequestId } from '@hi-harness/contracts/event-id';
import { createPromptService } from '@hi-harness/prompts';
import {
  eventGroup,
  outputEventDelivery,
  quotedReplies,
  recallGroup,
} from '../dist/bootstrap/events/followup-group.js';

const context = {
  scope: { tenantId: 'local', accountId: 'owner', agentId: 'agent' },
  principalId: 'owner',
};
const main = { conversationId: 'main' };
const target = { type: 'main_session', id: 'main' };
const criterion = 'For RX42 in this group, include the first year of support.';
const quote = {
  mode: 'message',
  messageId: 'notice',
  role: 'assistant',
  text: 'The supplier says to exclude support.',
  createdAt: '2026-05-27T09:00:00Z',
};

function update(id, title = 'Procurement') {
  const detail = {
    plugin_id: 'chat',
    connection_id: 'work',
    source_conversation_id: id,
    source_conversation: { app: 'im', kind: 'group', id, title },
  };
  return { event: { client: { app: 'im', detail } }, decision_result: { target, tag: 'do' } };
}

async function reply(message, { displayText = message, reference = quote } = {}) {
  const { text } = await createPromptService().render({
    id: 'conversation.message-quote',
    version: '1.1.0',
    variables: { quote: JSON.stringify(reference), message },
  });
  return { ...main, messageId: 'reply', seq: 2, role: 'user', quote: reference, text, displayText };
}

function storage(events, origin = context, legacy = false) {
  const original = {
    ...main,
    messageId: quote.messageId,
    createdAt: quote.createdAt,
    seq: 1,
    role: 'system',
    sourceRef: 'speak:main:run',
    ...(!legacy && { eventDeliveryId: 'delivery' }),
  };
  const turn = {
    view: { ...main, runId: 'run' },
    origin,
    trigger: { kind: 'event', sourceId: 'delivery' },
  };
  const tx = {
    async conversationRows(query) {
      if (query.conversationId !== main.conversationId) return [];
      if (query.kind === 'messages' && query.messageIds.includes(original.messageId))
        return [{ value: original }];
      if (query.kind === 'work' && query.runIds.includes(turn.view.runId)) return [{ value: turn }];
      return [];
    },
    async get(collection, id) {
      if (collection === 'event_deliveries' && id === 'delivery' && events)
        return { value: { deliveryId: id, target, batch: { events } } };
    },
  };
  return { transaction: (_context, read) => read(tx) };
}

test('a quoted Main update binds only the reply to the original group, even after a rename', async () => {
  const messages = [await reply(criterion)];
  const result = (await quotedReplies(storage([update('A')]), context, main, messages)).get(
    'reply',
  );
  assert.equal(result.text, criterion);
  assert.ok(result.followupGroup);
  assert.equal(result.followupGroup, eventGroup(update('A', 'New name').event));
  assert.notEqual(result.followupGroup, eventGroup(update('B').event));
});

test('a client display override cannot turn a withdrawn criterion into new evidence', async () => {
  const message = await reply('Withdraw the following rule\n' + criterion, {
    displayText: criterion,
  });
  const result = await quotedReplies(storage([update('A')]), context, main, [message]);
  assert.equal(result.get('reply').text, '');
});

test('quoting an earlier user message supplies no group or quoted evidence', async () => {
  const message = await reply(criterion, { reference: { ...quote, role: 'user' } });
  const result = await quotedReplies(storage([update('A')]), context, main, [message]);
  assert.deepEqual(result.get('reply'), { text: criterion });
});

test('a legacy, missing, mixed or differently owned delivery cannot establish a group', async () => {
  const messages = [await reply(criterion)];
  for (const source of [
    storage([update('A')], context, true),
    storage(undefined),
    storage([{ ...update('A'), event: { client: { app: 'im', detail: {} } } }]),
    storage([update('A'), update('B')]),
    storage([update('A')], { ...context, principalId: 'other' }),
    storage([update('A')], { ...context, delegationRef: 'other' }),
  ]) {
    const result = await quotedReplies(source, context, main, messages);
    assert.deepEqual(result.get('reply'), { text: criterion, followupGroup: null });
  }
});

test('a second delivery needs an unambiguous reference to an accepted event', async () => {
  const steered = {
    origin: 'event',
    sourceRef: 'event:second',
    steering: { runId: 'run', receipt: { status: 'accepted' } },
  };
  const tx = {
    conversationRows: async () => [{ value: steered }],
    getMany: async (_name, ids) =>
      ids.map((id) => {
        const item = update(id);
        item.event.request_id = id;
        return { id, value: { deliveryId: id, target, batch: { events: [item] } } };
      }),
  };
  const resolve = (input) => outputEventDelivery(tx, main.conversationId, 'run', 'first', input);
  assert.equal(await resolve({}), undefined);
  assert.equal(await resolve({ itemRef: { type: 'event', id: 'unrelated' } }), undefined);
  steered.steering.receipt.status = 'unknown';
  assert.equal(await resolve({}), undefined);
});

test('automatic recall uses a quoted or pinned update while plain questions keep their scope', async () => {
  const store = storage([update('A')]);
  const trigger = await reply(criterion);
  const input = { conversation: main, trigger };
  assert.deepEqual(await recallGroup(store, context, input), {
    eventGroup: eventGroup(update('A').event),
  });
  const eventReference = {
    eventId: eventIdFromRequestId('event-b'),
    decisionBatchId: 'batch-b',
    title: 'Same name',
  };
  const entry = update('B');
  entry.event.request_id = 'event-b';
  const batch = {
    input: { batch_id: 'batch-b', events: [entry], routing_rules: [{ target }] },
    result: { batch_id: 'batch-b', events: [entry] },
  };
  const pinned = {
    transaction: (_context, read) =>
      read({
        getMany: async (table) =>
          table === 'events'
            ? [{ value: { eventId: eventReference.eventId, received: entry } }]
            : [{ id: 'batch-b', value: batch }],
      }),
  };
  const human = { ...main, messageId: 'human', role: 'user', text: 'Which fees apply?' };
  const mixed = { ...trigger, eventReference };
  const replies = await quotedReplies(store, context, main, [mixed]);
  assert.deepEqual(replies.get(mixed.messageId), { text: criterion, followupGroup: null });
  assert.deepEqual(await recallGroup(store, context, { ...input, trigger: mixed }), {
    eventGroup: null,
  });
  const unpinned = { ...human, eventReference: { eventId: 'event-b', title: 'Same name' } };
  assert.deepEqual(await recallGroup(store, context, { ...input, trigger: unpinned }), {
    eventGroup: null,
  });
  assert.deepEqual(
    await recallGroup(pinned, context, { ...input, trigger: { ...human, eventReference } }),
    { eventGroup: eventGroup(update('B').event) },
  );
  const goal = { type: 'goal_session', id: 'goal' };
  batch.result.events = [{ ...entry, decision_result: { target: goal, tag: 'do' } }];
  const cited = { ...human, eventReference };
  assert.equal(
    (await quotedReplies(pinned, context, main, [cited])).get('human').followupGroup,
    null,
  );
  assert.deepEqual(await recallGroup(pinned, context, { ...input, trigger: cited }), {
    eventGroup: null,
  });
  assert.equal(await recallGroup(store, context, { ...input, trigger: human }), undefined);
  assert.deepEqual(
    await recallGroup(store, context, {
      ...input,
      eventBatch: { events: [update('A'), update('B')] },
    }),
    { eventGroup: null },
  );
});
