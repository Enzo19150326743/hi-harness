import {
  SourceConversationSchema,
  type Event,
  type EventRecord,
  type EventTarget,
  type RequestContext,
} from '@hi-harness/contracts';
import type { StorageTransaction, StoredRecord } from '@hi-harness/storage';
import type { EventDelivery } from './api.js';

export interface IngressEntry {
  claim?: { id: string; expiresAt: number; revision: number | null };
  /** Routing is frozen in the previous event batch; retry only the memory question. */
  memoryOnly?: boolean;
  eventId: string;
  state: 'new' | 'pending';
  /** Targets deferred because they were unavailable in a previous snapshot. */
  targets?: EventTarget[];
}

export interface InboxEntry {
  group?: { batchId: string; index: number };
  eventId: string;
  target: EventTarget;
  tag: 'do' | 'wait';
  enqueuedAt: string;
}

export interface SourceAdvancement {
  eventId: string;
  targets: EventTarget[];
  decidedAt: string;
}

export const inboxKey = (target: EventTarget, eventId: string) =>
  JSON.stringify([targetKey(target), eventId]);

export function sourceConversationKey(event: Event): string | undefined {
  const { connection_id, source_conversation_id } = event.client.detail;
  if (typeof connection_id !== 'string' || typeof source_conversation_id !== 'string')
    return undefined;
  const room = [connection_id, event.client.app, source_conversation_id];
  const supplied = event.client.detail.source_conversation;
  if (supplied === undefined) return JSON.stringify(room);
  const parsed = SourceConversationSchema.safeParse(supplied);
  if (!parsed.success) return undefined;
  const chat = parsed.data;
  if (
    chat.app !== event.client.app ||
    chat.id !== source_conversation_id ||
    (chat.connectionId !== undefined && chat.connectionId !== connection_id)
  )
    return undefined;

  // The previous body is indivisible. Never attach a mixed batch to a single topic.
  const messages = chat.messages ?? [];
  const first = messages[0];
  if (!first) return JSON.stringify(room);
  const { threadId, rootMessageId } = first;
  if (
    !messages.every(
      (m) =>
        m.threadId === threadId && (threadId !== undefined || m.rootMessageId === rootMessageId),
    )
  )
    return undefined;
  if (threadId !== undefined) return JSON.stringify([...room, 'thread', threadId]);
  if (rootMessageId !== undefined) return JSON.stringify([...room, 'root', rootMessageId]);
  return JSON.stringify(room);
}

export interface DeliveryEntry {
  delivery: EventDelivery;
  eventIds: string[];
  state: 'queued' | 'pending';
}

export const targetKey = (target: EventTarget) => JSON.stringify([target.type, target.id]);
export const scopeKey = ({ scope }: RequestContext) =>
  JSON.stringify([scope.tenantId, scope.accountId, scope.agentId]);

export function assertCurrentEvent(record: EventRecord) {
  if (record.evaluation && !('batchId' in record.evaluation))
    throw new Error('event_data_migration_required');
}

export function assertCurrentDelivery(entry: DeliveryEntry) {
  if (!entry.delivery) throw new Error('event_data_migration_required');
}

export async function listRecords<T>(tx: StorageTransaction, collection: string) {
  const records: StoredRecord<T>[] = [];
  let cursor: string | undefined;
  do {
    const page = await tx.list<T>(collection, { limit: 100, ...(cursor ? { cursor } : {}) });
    records.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return records;
}

export async function lastAdvancement(
  tx: StorageTransaction,
  record: EventRecord,
): Promise<import('@hi-harness/contracts').DecisionInput['last_advancement']> {
  const sourceKey = sourceConversationKey(record.received.event);
  if (!sourceKey) return undefined;
  const previous = (await tx.get<SourceAdvancement>('event_source_progress', sourceKey))?.value;
  if (!previous || previous.eventId === record.eventId) return undefined;
  const source = await tx.get<EventRecord>('events', previous.eventId);
  if (!source) throw new Error('event_not_found');
  // A pre-upgrade room entry can point at a threaded or mixed event.
  if (sourceConversationKey(source.value.received.event) !== sourceKey) return undefined;
  const { request_id, timestamp, body } = source.value.received.event;
  return {
    eventId: previous.eventId,
    request_id,
    timestamp,
    body,
    targets: previous.targets,
    decided_at: previous.decidedAt,
  };
}
