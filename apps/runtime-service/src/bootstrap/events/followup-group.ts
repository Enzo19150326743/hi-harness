import { createHash } from 'node:crypto';
import {
  SourceConversationSchema,
  type DecidedEventsBatch,
  type ConversationView,
  type Event,
  type MessageView,
  type OutputInput,
  type RequestContext,
} from '@hi-harness/contracts';
import { createPromptService } from '@hi-harness/prompts';
import { type ConversationContextPort, quotedEventDeliveries } from '@hi-harness/conversations';
import type { EventDelivery, EventService } from '@hi-harness/events';
import type { StorageService, StorageTransaction } from '@hi-harness/storage';
import { eventIdFromRequestId } from '@hi-harness/contracts/event-id';

/** A room name can change or be reused. Bind only to consistent channel locators. */
export function eventGroup(event: Event): string | null {
  const { app, detail } = event.client;
  const { connection_id: connection, plugin_id: plugin, source_conversation_id: id } = detail;
  if (
    typeof connection !== 'string' ||
    !connection.trim() ||
    typeof plugin !== 'string' ||
    !plugin.trim()
  )
    return null;
  const chat = SourceConversationSchema.safeParse(detail.source_conversation).data;
  if (
    !chat ||
    chat.kind !== 'group' ||
    chat.app !== app ||
    !app.trim() ||
    chat.id !== id ||
    !chat.id.trim() ||
    (chat.connectionId !== undefined && chat.connectionId !== connection)
  )
    return null;
  return createHash('sha256')
    .update(JSON.stringify([plugin, connection, app, id]))
    .digest('hex');
}

/** No single group can speak for a mixed batch. Per-event follow-ups still
 * check each original independently. */
export function batchGroup(batch: DecidedEventsBatch, conversationId: string) {
  let key: string | undefined;
  let action = false;
  for (const { event, decision_result: decision } of batch.events) {
    if (decision.target.type !== 'main_session' || decision.target.id !== conversationId)
      return null;
    if (decision.tag === 'do') action = true;
    const group = eventGroup(event);
    if (!group || (key && key !== group)) return null;
    key = group;
  }
  return action && key ? key : null;
}

/**
 * An event run can accept further deliveries before it publishes a reminder.
 * Use only that run's accepted inputs. An event reference can disambiguate
 * deliveries, but it cannot name an unrelated event from the archive.
 */
export async function outputEventDelivery(
  tx: StorageTransaction,
  conversationId: string,
  runId: string,
  initial: string,
  input: OutputInput,
) {
  const eventIds = new Set([
    ...(input.itemRef?.type === 'event' ? [input.itemRef.id] : []),
    ...(input.recheck?.eventId ? [input.recheck.eventId] : []),
    ...(input.actions ?? []).flatMap((a) => (a.recheck?.eventId ? [a.recheck.eventId] : [])),
  ]);
  if (eventIds.size > 1 || (input.itemRef && !eventIds.size)) return;
  const deliveries = new Set([initial]);
  const rows = await tx.conversationRows<MessageView>({
    kind: 'messages',
    conversationId,
    steeringRunId: runId,
  });
  for (const { value: m } of rows) {
    if (m.origin !== 'event') continue;
    if (m.steering?.receipt.status !== 'accepted' || !m.sourceRef?.startsWith('event:')) return;
    deliveries.add(m.sourceRef.slice('event:'.length));
  }
  if (deliveries.size > 1 && !eventIds.size) return;
  let match: string | undefined;
  for (const { id, value } of await tx.getMany<EventDelivery>('event_deliveries', [
    ...deliveries,
  ])) {
    if (
      id !== value.deliveryId ||
      value.target.type !== 'main_session' ||
      value.target.id !== conversationId
    )
      continue;
    if (
      !value.batch.events.some(
        ({ event, decision_result }) =>
          decision_result.tag === 'do' &&
          (!eventIds.size || eventIds.has(eventIdFromRequestId(event.request_id))),
      )
    )
      continue;
    if (match) return;
    match = id;
  }
  return match;
}

/** Keep the quoted material out of user evidence. Only a verified Main event
 * can additionally contribute a group locator, never the words of a quote. */
export async function quotedReplies(
  storage: StorageService,
  context: RequestContext,
  conversation: Pick<ConversationView, 'purpose' | 'conversationId'>,
  messages: readonly MessageView[],
) {
  const replies = messages.filter(
    (m) => m.quote && m.role === 'user' && !m.origin && !m.cardResponse && !m.userInputReply,
  );
  const sources = new Map<string, { text: string; followupGroup?: string | null }>();
  if (!replies.length) return sources;
  const prompts = createPromptService();
  for (const m of replies) {
    // displayText may be a client override. Verify it against the complete stored turn.
    const text = m.displayText ?? '';
    const rendered = await prompts.render({
      id: 'conversation.message-quote',
      version: '1.1.0',
      variables: { quote: JSON.stringify(m.quote), message: text },
    });
    sources.set(m.messageId, { text: rendered.text === m.text ? text : '' });
  }
  if (
    (conversation.purpose ?? 'main') !== 'main' ||
    !replies.some((r) => r.quote?.role === 'assistant')
  )
    return sources;
  const { conversationId } = conversation;
  await storage.transaction(context, async (tx) => {
    const links = await quotedEventDeliveries(tx, context, conversationId, replies);
    const groups = new Map<string, string | null>();
    for (const id of new Set(links.values())) {
      if (!id) continue;
      const delivery = (await tx.get<EventDelivery>('event_deliveries', id))?.value;
      if (
        delivery?.deliveryId === id &&
        delivery.target.type === 'main_session' &&
        delivery.target.id === conversationId
      )
        groups.set(id, batchGroup(delivery.batch, conversationId));
    }
    for (const [messageId, id] of links)
      sources.get(messageId)!.followupGroup = id ? (groups.get(id) ?? null) : null;
  });
  return sources;
}

/** The keyword path can rediscover a rule even if no follow-up was selected. */
export async function recallGroup(
  storage: StorageService,
  context: RequestContext,
  input: Parameters<ConversationContextPort['compile']>[1],
  events?: Pick<EventService, 'get'>,
) {
  const { conversation, trigger, eventBatch } = input;
  if (eventBatch) return { eventGroup: batchGroup(eventBatch, conversation.conversationId) };
  if ((conversation.purpose ?? 'main') !== 'main' || trigger.role !== 'user' || trigger.origin)
    return;
  if (trigger.eventReference) {
    if (trigger.quote || !trigger.eventReference.decisionBatchId) return { eventGroup: null };
    // withEventContext has already checked membership in the pinned batch.
    const record = await events?.get(context, trigger.eventReference.eventId);
    return { eventGroup: record ? eventGroup(record.received.event) : null };
  }
  if (trigger.quote?.role !== 'assistant') return;
  const replies = await quotedReplies(storage, context, conversation, [trigger]);
  const key = replies.get(trigger.messageId)?.followupGroup;
  if (key !== undefined) return { eventGroup: key };
}
