import { tokenizeMemoryText } from '@hi-harness/memory';
import { createHash } from 'node:crypto';
import {
  SourceConversationSchema,
  type DecidedEventsBatch,
  type ConversationView,
  type Event,
  type Goal,
  type MessageView,
  type OutputInput,
  type RequestContext,
} from '@hi-harness/contracts';
import { createPromptService } from '@hi-harness/prompts';
import { type ConversationContextPort, quotedEventDeliveries } from '@hi-harness/conversations';
import type { EventBatch, EventDelivery, EventService } from '@hi-harness/events';
import type { SqliteStorageHandle, StorageService, StorageTransaction } from '@hi-harness/storage';
import { eventIdFromRequestId } from '@hi-harness/contracts/event-id';

// Only body values describe new information. Repeated JSON keys, client details and
// source-provided conversation history must not manufacture a match.
export function bodyText(body: Event['body']): string {
  let text = '';
  function collect(value: Event['body']) {
    if (typeof value === 'string') text += value.slice(0, 4096 - text.length) + '\n';
    else if (value && typeof value === 'object') {
      for (const part of Object.values(value)) {
        if (text.length >= 4096) break;
        collect(part);
      }
    }
  }
  collect(body);
  return text.trim();
}

// Match a stable identifier even when the organizer kept surrounding
// punctuation in the user's literal subject. Do not split compound IDs.
function codes(text: string) {
  return [
    ...new Set(
      (text.match(/[a-z0-9]+(?:[._:/-][a-z0-9]+)*/g) ?? []).filter(
        (x) => x.length >= 4 && /[a-z]/.test(x) && /\d/.test(x),
      ),
    ),
  ];
}

/** A room alone never identifies the subject of a project check. */
export function matchesSubject(
  scope: string,
  normalized: string,
  terms: ReadonlySet<string>,
  bound = false,
) {
  if (bound) {
    const ids = codes(scope);
    if (ids.length === 1) return codes(normalized).includes(ids[0]!);
  }
  return /^[a-z0-9]+$/.test(scope) ? terms.has(scope) : normalized.includes(scope);
}

export type InactiveSourceGoal = Pick<
  Goal,
  'homeConversationId' | 'ownerPrincipalId' | 'title' | 'state'
>;

/** Decision already reads this list. Execution rechecks it once, on demand. */
export async function inactiveSourceGoals(
  store: Pick<SqliteStorageHandle['goals'], 'list'>,
  context: RequestContext,
) {
  const rows: (InactiveSourceGoal & Pick<Goal, 'goalId' | 'goalSessionId'>)[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(context.scope, {
      limit: 100,
      filter: { states: ['paused', 'achieved', 'cancelled'] },
      ...(cursor ? { cursor } : {}),
    });
    for (const goal of page.items) {
      const { goalId, goalSessionId, ownerPrincipalId, homeConversationId, title, state } = goal;
      if (ownerPrincipalId === context.principalId && state !== 'active')
        rows.push({ goalId, goalSessionId, ownerPrincipalId, homeConversationId, title, state });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

/** A source identifies where to look. It does not restart a stopped project.
 * Use a full title or a distinct code, never a substring of another project. */
export function inactiveCheck(
  goals: readonly InactiveSourceGoal[],
  context: RequestContext,
  main: string,
  homes: readonly string[],
  subject: string,
) {
  const scope = subject.normalize('NFKC').trim().toLowerCase();
  const ids = codes(scope);
  return goals.some((g) => {
    if (
      g.state === 'active' ||
      g.ownerPrincipalId !== context.principalId ||
      (g.homeConversationId !== main && !homes.includes(g.homeConversationId))
    )
      return false;
    const title = g.title.normalize('NFKC').trim().toLowerCase();
    return (
      title === scope ||
      (ids.length === 1 && codes(title).includes(ids[0]!)) ||
      (/[a-z]/.test(scope) && /\d/.test(scope) && title.split(/[\s()[\]]+/u).includes(scope))
    );
  });
}

/** Opaque source identity. Keep existing room hashes stable across upgrades. */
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
  // The channel owns the resource locator. A URL, a subject line and
  // arbitrary fields in body/context cannot confer source identity.
  const resource = detail.source_resource;
  if (resource !== undefined) {
    if (
      !resource ||
      typeof resource !== 'object' ||
      Array.isArray(resource) ||
      !app.trim() ||
      id !== undefined ||
      detail.source_conversation !== undefined
    )
      return null;
    const { kind, id: key } = resource;
    if (
      (kind !== 'document' && kind !== 'mail' && kind !== 'mail_thread') ||
      typeof key !== 'string' ||
      !key.trim() ||
      key.length > 512
    )
      return null;
    const digest = createHash('sha256')
      .update(JSON.stringify([plugin, connection, app, kind, key]))
      .digest('hex');
    return kind + ':' + digest;
  }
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
  const sources = new Map<string, { text: string; followupGroup?: string | null }>();
  // A direct Activity citation has no assistant quote. Recheck the exact
  // recorded event and Main audience, including a no-action dispatch.
  const cited = messages.filter(
    (m) =>
      m.eventReference &&
      !m.quote &&
      m.role === 'user' &&
      !m.origin &&
      !m.cardResponse &&
      !m.userInputReply,
  );
  for (const m of cited) sources.set(m.messageId, { text: m.text, followupGroup: null });
  if (cited.length && (conversation.purpose ?? 'main') === 'main') {
    await storage.transaction(context, async (tx) => {
      const pinned = cited.filter((m) => !m.sourceRef && m.eventReference!.decisionBatchId);
      const ids = [...new Set(pinned.map((m) => m.eventReference!.eventId))];
      const batches = [...new Set(pinned.map((m) => m.eventReference!.decisionBatchId!))];
      if (!ids.length) return;
      const records = await tx.getMany<import('@hi-harness/contracts').EventRecord>('events', ids);
      const attempts = await tx.getMany<EventBatch>('event_batches', batches);
      const events = new Map(records.map((r) => [r.value.eventId, r.value.received.event]));
      const byBatch = new Map(attempts.map((r) => [r.id, r.value]));
      for (const m of pinned) {
        const { eventId, decisionBatchId } = m.eventReference!;
        const event = events.get(eventId);
        const batch = byBatch.get(decisionBatchId!);
        const input = batch?.input;
        if (
          !event ||
          !input ||
          input.batch_id !== decisionBatchId ||
          !batch.result ||
          batch.result.batch_id !== decisionBatchId ||
          m.conversationId !== conversation.conversationId ||
          eventIdFromRequestId(event.request_id) !== eventId
        )
          continue;
        const main = (target: import('@hi-harness/contracts').EventTarget) =>
          target.type === 'main_session' && target.id === conversation.conversationId;
        if (
          (event.target && !main(event.target)) ||
          !input.routing_rules.some((r) => main(r.target))
        )
          continue;
        const original = input.events.find((x) => x.event.request_id === event.request_id)?.event;
        const key = eventGroup(event);
        if (!original || !key || eventGroup(original) !== key) continue;
        const entries = batch.result.events.filter((x) => x.event.request_id === event.request_id);
        const eligible =
          entries.some((x) => main(x.decision_result.target)) &&
          entries.every((x) => eventGroup(x.event) === key);
        if (
          eligible ||
          (!entries.length && !event.target && batch.dispatch?.noAction.includes(eventId))
        )
          sources.get(m.messageId)!.followupGroup = key;
      }
    });
  }
  const replies = messages.filter(
    (m) => m.quote && m.role === 'user' && !m.origin && !m.cardResponse && !m.userInputReply,
  );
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
  if (eventBatch) {
    const group = batchGroup(eventBatch, conversation.conversationId);
    if (!group || trigger.role === 'user') return { eventGroup: group };
    const inactive = (await input.inactiveEventGoals?.()) ?? [];
    const material = eventBatch.events
      .filter(({ decision_result }) => decision_result.tag === 'do')
      .map(({ event }) => {
        const body = bodyText(event.decision_preview?.body ?? event.body);
        return {
          normalized: body.normalize('NFKC').toLowerCase(),
          terms: new Set(tokenizeMemoryText(body)),
        };
      });
    return {
      eventGroup: group,
      matchesSubject: (scope: string, homes: readonly string[]) =>
        !inactiveCheck(inactive, context, conversation.conversationId, homes, scope) &&
        (group.includes(':') ||
          material.some(({ normalized, terms }) =>
            matchesSubject(
              scope.normalize('NFKC').toLowerCase(),
              normalized,
              terms,
              !!homes.length,
            ),
          )),
    };
  }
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
