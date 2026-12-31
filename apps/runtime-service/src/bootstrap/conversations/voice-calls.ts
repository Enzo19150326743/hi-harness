import {
  ApplicationError,
  type EventRecord,
  type OutputService,
  type RequestContext,
  type RuntimeEvent,
  type VoiceCallRecord,
} from '@hi-harness/contracts';
import type { ChatService, ConversationService } from '@hi-harness/conversations';
import { createScopedSecretStore, type SecretStore } from '@hi-harness/credentials';
import {
  createVoiceCallService,
  type ConditionCheckResult,
  type ManagedVoiceCallService,
  type PendingApprovalMatch,
} from '@hi-harness/notifications';
import type { SchedulerService } from '@hi-harness/scheduler';
import type { SqliteStorageHandle } from '@hi-harness/storage';

interface StoredRunDetailLike {
  run?: {
    runId?: string;
    conversationId?: string;
    status?: string;
  };
  events?: RuntimeEvent[];
}

export function createRuntimeVoiceCalls(options: {
  storage: SqliteStorageHandle;
  secrets: SecretStore;
  conversations: Pick<ConversationService, 'snapshot' | 'notifyRunUpdated'>;
  chat?: Pick<ChatService, 'pendingApprovals'>;
  outputs?: () => OutputService | undefined;
  scheduler: () => SchedulerService | undefined;
  now?: () => Date;
}): ManagedVoiceCallService {
  async function readRunDetail(
    context: RequestContext,
    runId: string,
  ): Promise<StoredRunDetailLike | null> {
    const raw = await options.storage.readRecordValue(context, 'conversation-run-details', runId);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return raw as StoredRunDetailLike;
  }

  function extractPendingApprovals(
    detail: StoredRunDetailLike,
    runId: string,
  ): PendingApprovalMatch[] {
    if (detail.run?.status !== 'awaiting_approval' || !Array.isArray(detail.events)) return [];
    const pending = new Map<string, PendingApprovalMatch>();
    for (const event of detail.events) {
      if (event.type === 'approval_required') {
        pending.set(event.approvalRef, {
          runId,
          approvalRef: event.approvalRef,
          approvalId: event.request.id,
        });
      } else if (event.type === 'approval_resolved') {
        pending.delete(event.approvalRef);
      }
    }
    return [...pending.values()];
  }

  async function verifyItemRefPending(
    context: RequestContext,
    itemRef: NonNullable<VoiceCallRecord['itemRef']>,
  ): Promise<ConditionCheckResult> {
    if (itemRef.type === 'task') {
      const task = await options.storage.tasks.get(context.scope, itemRef.id);
      if (!task) return { pending: false, reason: 'already_handled' };
      const resolved = task.state === 'done' || task.state === 'closed';
      return resolved ? { pending: false, reason: 'already_handled' } : { pending: true };
    }
    if (itemRef.type === 'goal') {
      const goal = await options.storage.goals.get(context.scope, itemRef.id);
      if (!goal) return { pending: false, reason: 'already_handled' };
      return goal.state === 'active'
        ? { pending: true }
        : { pending: false, reason: 'already_handled' };
    }
    // Event reference: verify the event record exists and has not passed its decision window or action deadline.
    const raw = await options.storage.readRecordValue(context, 'events', itemRef.id);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { pending: false, reason: 'already_handled' };
    }
    const event = raw as Partial<EventRecord>;
    if (event.evaluation?.status === 'discarded') {
      return { pending: false, reason: 'already_handled' };
    }
    const currentMs = options.now?.().getTime() ?? Date.now();
    if (typeof event.expiredAt === 'string' && event.expiredAt.trim().length > 0) {
      const expiredMs = Date.parse(event.expiredAt);
      if (!Number.isFinite(expiredMs) || expiredMs <= currentMs) {
        return { pending: false, reason: 'already_handled' };
      }
    }
    const detail = event.received?.event?.client?.detail;
    const rawDeadline =
      detail && typeof detail === 'object' && !Array.isArray(detail)
        ? (detail as Record<string, unknown>)['action_deadline']
        : undefined;
    if (typeof rawDeadline === 'string' && rawDeadline.trim().length > 0) {
      const deadlineMs = Date.parse(rawDeadline);
      if (Number.isFinite(deadlineMs) && deadlineMs <= currentMs) {
        return { pending: false, reason: 'already_handled' };
      }
    }
    return { pending: true };
  }

  const fallbackTimers = new Map<string, ReturnType<typeof setTimeout>>();

  return createVoiceCallService({
    storage: options.storage,
    ...(options.now ? { now: options.now } : {}),
    secrets: {
      read: (context, key) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').read(key),
      write: (context, key, value) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').write(
          key,
          value,
        ),
      delete: (context, key) =>
        createScopedSecretStore(options.secrets, context, 'notifications', 'voice-call').delete(
          key,
        ),
    },
    ...(options.outputs
      ? {
          getOutputSettings: async (context) => {
            const outputs = options.outputs?.();
            if (!outputs) {
              return {
                reviewModel: null,
                dailyLimit: 12,
                cooldownMinutes: 5,
                quietEnabled: false,
                quietStart: 22,
                quietStartMinute: 0,
                quietEnd: 8,
                quietEndMinute: 0,
                mutedItems: [],
              };
            }
            return outputs.settings(context);
          },
        }
      : {}),
    schedule(context, key, atIso, callback) {
      const scheduler = options.scheduler();
      if (scheduler) {
        scheduler.clock.schedule(context, key, Date.parse(atIso), async () => {
          await callback();
        });
        return;
      }
      const existing = fallbackTimers.get(key);
      if (existing) clearTimeout(existing);
      const delay = Math.max(0, Date.parse(atIso) - (options.now?.().getTime() ?? Date.now()));
      const timer = setTimeout(() => {
        fallbackTimers.delete(key);
        void callback();
      }, delay);
      timer.unref?.();
      fallbackTimers.set(key, timer);
    },
    cancel(context, key) {
      const scheduler = options.scheduler();
      if (scheduler) {
        scheduler.clock.cancel(context, key);
      }
      const existing = fallbackTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        fallbackTimers.delete(key);
      }
    },
    async resolveRun(context, runId) {
      const detail = await readRunDetail(context, runId);
      const conversationId = detail?.run?.conversationId;
      return typeof conversationId === 'string' && conversationId ? { conversationId } : null;
    },
    async listPendingApprovalsForConversation(context, conversationId, runId) {
      const snapshot = await options.conversations.snapshot(context);
      const matches: PendingApprovalMatch[] = [];
      for (const turn of snapshot.turns) {
        if (
          turn.conversationId !== conversationId ||
          turn.state !== 'awaiting_approval' ||
          !turn.runId ||
          (runId && turn.runId !== runId)
        ) {
          continue;
        }
        const detail = await readRunDetail(context, turn.runId);
        if (!detail) continue;
        matches.push(...extractPendingApprovals(detail, turn.runId));
      }
      return matches;
    },
    async isConditionStillPending(
      context,
      record: VoiceCallRecord & { approvalRef?: string },
    ): Promise<ConditionCheckResult> {
      if (record.category === 'approval_pending') {
        if (!record.runId) {
          return { pending: false, reason: 'unverifiable_condition' };
        }
        if (record.conversationId && options.chat?.pendingApprovals) {
          try {
            const pending = await options.chat.pendingApprovals(
              context,
              record.conversationId,
              record.runId,
            );
            const stillOpen = record.approvalId
              ? pending.some((item) => item.id === record.approvalId)
              : pending.length > 0;
            return stillOpen ? { pending: true } : { pending: false, reason: 'already_handled' };
          } catch (error) {
            if (error instanceof ApplicationError && error.code === 'not_found') {
              return { pending: false, reason: 'already_handled' };
            }
          }
        }
        const detail = await readRunDetail(context, record.runId);
        if (!detail) return { pending: false, reason: 'already_handled' };
        const pending = extractPendingApprovals(detail, record.runId);
        const stillOpen = record.approvalRef
          ? pending.some((item) => item.approvalRef === record.approvalRef)
          : record.approvalId
            ? pending.some((item) => item.approvalId === record.approvalId)
            : pending.length > 0;
        return stillOpen ? { pending: true } : { pending: false, reason: 'already_handled' };
      }

      if (record.itemRef) {
        return verifyItemRefPending(context, record.itemRef);
      }

      if (record.category === 'task_attention') {
        return { pending: false, reason: 'unverifiable_condition' };
      }

      // Immediate urgent_alert requested directly without delay can proceed once;
      // delayed urgent_alert without an itemRef cannot be revalidated at due time.
      const delayed = Date.parse(record.scheduledFor) > Date.parse(record.createdAt);
      if (delayed) {
        return { pending: false, reason: 'unverifiable_condition' };
      }
      return { pending: true };
    },
    async onCallOutcome(context, record) {
      if (
        record.conversationId &&
        record.runId &&
        ['placed', 'answered', 'unanswered', 'failed', 'unknown_outcome'].includes(record.state)
      ) {
        await options.conversations
          .notifyRunUpdated(context, record.conversationId, record.runId)
          .catch(() => {});
      }
    },
  });
}
