import {
  dataScopeKey,
  type AttentionSnapshot,
  type MessageView,
  type RequestContext,
} from '@hi-harness/contracts';
import { reportedSidechatRunIds } from '@hi-harness/conversations';
import type { StorageService } from '@hi-harness/storage';

const collection = 'attention-read-receipts';
const receipt = (ctx: RequestContext, conversationId: string, messageId: string) =>
  JSON.stringify([ctx.principalId, conversationId, messageId]);

export function createAttentionReadReceipts(
  storage: StorageService,
  onRead?: (ctx: RequestContext, conversationId: string, ids: string[]) => Promise<void>,
) {
  const listeners = new Map<string, Set<() => void>>();
  const scope = (ctx: RequestContext) => JSON.stringify([dataScopeKey(ctx.scope), ctx.principalId]);
  return {
    subscribe(ctx: RequestContext, notify: () => void) {
      const id = scope(ctx);
      const group = listeners.get(id) ?? new Set();
      group.add(notify);
      listeners.set(id, group);
      return () => {
        group.delete(notify);
        if (!group.size) listeners.delete(id);
      };
    },
    async mark(ctx: RequestContext, conversationId: string, ids: string[]) {
      const changed = await storage.transaction(ctx, async (tx) => {
        const existing = new Set(
          (
            await tx.getMany<boolean>(
              collection,
              ids.map((id) => receipt(ctx, conversationId, id)),
            )
          ).map((row) => row.id),
        );
        const missing = ids.filter((id) => !existing.has(receipt(ctx, conversationId, id)));
        if (!missing.length) return [];
        const rows = await tx.conversationRows<MessageView>({
          kind: 'messages',
          conversationId,
          messageIds: missing,
        });
        const visible = new Set(
          rows
            .filter(
              ({ value: m }) =>
                m.role !== 'user' &&
                m.origin !== 'event' &&
                m.origin !== 'session' &&
                (m.displayText ?? m.text).trim(),
            )
            .map((row) => row.value.messageId),
        );
        // Older conversations can project a final directly from its Run.
        const legacy = missing
          .filter((id) => id.startsWith('assistant-') && !visible.has(id))
          .map((id) => id.slice('assistant-'.length));
        if (legacy.length) {
          const runs = await tx.getConversationRuns(legacy);
          for (const { value: run } of runs)
            if (run.conversationId === conversationId && run.status === 'succeeded')
              visible.add('assistant-' + run.runId);
        }
        for (const id of visible)
          await tx.put(collection, {
            id: receipt(ctx, conversationId, id),
            expectedRevision: null,
            value: true,
          });
        return [...visible];
      });
      if (changed.length) {
        for (const notify of listeners.get(scope(ctx)) ?? []) notify();
        await onRead?.(ctx, conversationId, changed);
      }
    },
    async annotate(ctx: RequestContext, snapshot: AttentionSnapshot): Promise<AttentionSnapshot> {
      const candidates = snapshot.items.filter(
        (item) => item.kind === 'result' && !item.requiresAction && item.messageId,
      );
      if (!candidates.length) return snapshot;
      const keys = candidates.map((item) => receipt(ctx, item.conversationId, item.messageId!));
      const sidechatIds = [
        ...new Set(
          candidates
            .filter((item) => item.conversationPurpose === 'history' && item.runId)
            .map((item) => item.conversationId),
        ),
      ];
      const { seen, reportedRuns } = await storage.transaction(ctx, async (tx) => {
        const rows = await tx.getMany<boolean>(collection, keys);
        const reportedRuns = sidechatIds.length
          ? await reportedSidechatRunIds(tx, sidechatIds)
          : new Map<string, string>();
        return { seen: new Set(rows.map((row) => row.id)), reportedRuns };
      });
      const read = new Set(
        candidates
          .filter(
            (item, i) =>
              seen.has(keys[i]!) ||
              (item.conversationPurpose === 'history' &&
                !!item.runId &&
                reportedRuns.get(item.conversationId) === item.runId),
          )
          .map((item) => item.key),
      );
      if (!read.size) return snapshot;
      return {
        ...snapshot,
        items: snapshot.items.map((item) => (read.has(item.key) ? { ...item, seen: true } : item)),
      };
    },
  };
}

export async function hasAttentionReceipt(
  tx: import('@hi-harness/storage').StorageTransaction,
  ctx: RequestContext,
  conversationId: string,
  messageId: string,
) {
  if ((await tx.get<boolean>(collection, receipt(ctx, conversationId, messageId)))?.value)
    return true;
  const reportedRunId = (await reportedSidechatRunIds(tx, [conversationId])).get(conversationId);
  if (!reportedRunId) return false;
  if (messageId === 'assistant-' + reportedRunId) return true;
  const [row] = await tx.conversationRows<MessageView>({
    kind: 'messages',
    conversationId,
    messageIds: [messageId],
  });
  return row?.value.originRunId === reportedRunId;
}
