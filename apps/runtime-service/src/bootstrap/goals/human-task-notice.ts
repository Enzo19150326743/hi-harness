import {
  ApplicationError,
  dataScopeKey,
  formatTaskTime,
  hostTimezone,
  resolveTaskTime,
  type RequestContext,
  type Task,
  type TaskOwner,
  type ToolOrigin,
} from '@hi-harness/contracts';
import type { ConversationService } from '@hi-harness/conversations';
import { createGoalTaskService, type GoalTaskService } from '@hi-harness/goals';
import {
  HUMAN_TASK_NOTICES_COLLECTION,
  HUMAN_TASK_NOTICES_PENDING_COLLECTION,
  type HumanTaskNoticeRecord,
  type PendingHumanTaskNoticeInput,
  type PendingHumanTaskNoticeMarker,
  type SqliteStorageHandle,
  type StoredRecord,
} from '@hi-harness/storage';
import type { DisplayLanguage } from '../schedules/default-schedule-text.js';

const MARKDOWN_HTTP_LINK =
  /(?<!!)\[[^\]\n]+\]\(\s*(?:<(https?:\/\/[^<>\s]+)>|(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+))\s*\)/g;
const SENSITIVE_QUERY_KEYS =
  /^(?:access_?token|api_?key|secret|password|passwd|private_?key|client_?secret|bearer)$/i;

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Extract the first sanitized http(s) Markdown link from task description without credentials. */
export function extractFirstActionableHttpLink(description: string): string | undefined {
  for (const match of description.matchAll(MARKDOWN_HTTP_LINK)) {
    const raw = match[1] ?? match[2];
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) continue;
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    if (parsed.username || parsed.password) continue;
    let hasSensitiveParam = false;
    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_KEYS.test(key)) {
        hasSensitiveParam = true;
        break;
      }
    }
    if (hasSensitiveParam) continue;
    return parsed.href.replaceAll('(', '%28').replaceAll(')', '%29');
  }
  return undefined;
}

/** Format a concise single-line Main chat notice for a Goal background human Task creation. */
export function formatHumanTaskCreatedNotice(input: {
  task: Pick<Task, 'title' | 'description' | 'dueAt'>;
  goalTitle?: string | undefined;
  locale: DisplayLanguage;
  timezone?: string | undefined;
}): string {
  const title = singleLine(input.task.title);
  const goalTitle = input.goalTitle ? singleLine(input.goalTitle) : '';
  const due =
    input.task.dueAt && Number.isFinite(Date.parse(input.task.dueAt))
      ? formatTaskTime(input.task.dueAt, input.timezone ?? hostTimezone())
      : undefined;
  const link = extractFirstActionableHttpLink(input.task.description);
  if (input.locale === 'zh-CN') {
    const details = [goalTitle, due ? `截止 ${due}` : '', link ? `[去处理](${link})` : '']
      .filter(Boolean)
      .join(' · ');
    return details ? `已记待办「${title}」（${details}）` : `已记待办「${title}」`;
  }
  const details = [goalTitle, due ? `due ${due}` : '', link ? `[Open](${link})` : '']
    .filter(Boolean)
    .join(' · ');
  return details ? `New to-do: "${title}" (${details})` : `New to-do: "${title}"`;
}

export const HUMAN_TASK_NOTICE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const HUMAN_TASK_NOTICE_PRUNE_MAX_PAGES = 50;
const DELIVER_CONFLICT_MAX_ATTEMPTS = 3;

export type HumanTaskNoticeDeliveryResult = 'delivered' | 'skipped';

export type HumanTaskMainNoticeStatus =
  | 'synced'
  | 'skipped'
  | 'sync_failed'
  | 'main_background_pending';

export type HostTaskCreationInput = Omit<
  Parameters<GoalTaskService['createTask']>[1],
  'pendingNotice' | 'creationReceipt'
> & {
  origin?: ToolOrigin;
  userTaskAction?: boolean;
};

export type HostTaskCreationResult =
  | Exclude<Awaited<ReturnType<GoalTaskService['createTask']>>, { status: 'created' }>
  | (Extract<Awaited<ReturnType<GoalTaskService['createTask']>>, { status: 'created' }> & {
      mainNotice?: HumanTaskMainNoticeStatus;
    });

/**
 * Host-level coordinator for human-task creation side effects (atomic pending Main notices for
 * Goal background creations, host creation receipts for Main turns, single-transaction delivery,
 * startup reconciliation, and bounded TTL pruning).
 */
export function createHumanTaskNoticeSync(options: {
  storage: SqliteStorageHandle;
  operations?: GoalTaskService;
  conversations: ConversationService | (() => ConversationService);
  locale: () => Promise<DisplayLanguage> | DisplayLanguage;
  timezone?: string;
  now?: () => Date;
  retentionMs?: number;
  /** Optional test hook invoked inside the delivery transaction after reading a pending notice, before append. */
  beforeAppendAttempt?(taskId: string): Promise<void>;
  onError?(error: unknown): void;
}) {
  const { storage } = options;
  const operations = options.operations ?? createGoalTaskService(storage);
  const now = options.now ?? (() => new Date());
  const retentionMs = options.retentionMs ?? HUMAN_TASK_NOTICE_RETENTION_MS;
  const resolveConversations = () =>
    typeof options.conversations === 'function' ? options.conversations() : options.conversations;
  const inFlight = new Map<string, Promise<HumanTaskNoticeDeliveryResult>>();

  async function prepare(
    context: RequestContext,
    input: { title: string; description: string; dueAt: string | null; owner: TaskOwner },
  ): Promise<PendingHumanTaskNoticeInput> {
    const main = await resolveConversations().main(context);
    const goal =
      'goalId' in input.owner ? await storage.goals.get(context.scope, input.owner.goalId) : null;
    const goalTitle =
      goal && goal.ownerPrincipalId === context.principalId ? goal.title : undefined;
    const locale = await options.locale();
    return {
      principalId: context.principalId,
      conversationId: main.conversationId,
      text: formatHumanTaskCreatedNotice({
        task: { title: input.title, description: input.description, dueAt: input.dueAt },
        goalTitle,
        locale,
        timezone: options.timezone,
      }),
    };
  }

  async function deliverOnce(
    context: RequestContext,
    taskId: string,
  ): Promise<HumanTaskNoticeDeliveryResult> {
    for (let attempt = 0; attempt < DELIVER_CONFLICT_MAX_ATTEMPTS; attempt++) {
      let outcome: HumanTaskNoticeDeliveryResult = 'skipped';
      let preparedRow: StoredRecord<HumanTaskNoticeRecord> | null = null;
      try {
        const message = await resolveConversations().appendExternalMessageIf(context, {
          async prepare(tx) {
            const row = await tx.get<HumanTaskNoticeRecord>(HUMAN_TASK_NOTICES_COLLECTION, taskId);
            if (!row) {
              const pending = await tx.get<PendingHumanTaskNoticeMarker>(
                HUMAN_TASK_NOTICES_PENDING_COLLECTION,
                taskId,
              );
              if (pending && pending.value.principalId === context.principalId) {
                await tx.delete(HUMAN_TASK_NOTICES_PENDING_COLLECTION, taskId);
              }
              return null;
            }
            if (row.value.principalId !== context.principalId) return null;
            if (row.value.status === 'delivered') {
              if (await tx.get(HUMAN_TASK_NOTICES_PENDING_COLLECTION, taskId)) {
                await tx.delete(HUMAN_TASK_NOTICES_PENDING_COLLECTION, taskId);
              }
              outcome = 'delivered';
              return null;
            }
            preparedRow = row;
            await options.beforeAppendAttempt?.(taskId);
            return {
              conversationId: row.value.conversationId,
              messageKey: row.value.messageKey,
              sourceRef: row.value.sourceRef,
              text: row.value.text,
            };
          },
          async onAppended(tx, appended) {
            if (preparedRow) {
              await tx.put(HUMAN_TASK_NOTICES_COLLECTION, {
                id: taskId,
                expectedRevision: preparedRow.revision,
                value: {
                  ...preparedRow.value,
                  status: 'delivered',
                  messageId: appended.messageId,
                  deliveredAt: now().toISOString(),
                },
              });
            }
            await tx.delete(HUMAN_TASK_NOTICES_PENDING_COLLECTION, taskId);
          },
        });
        return message !== null ? 'delivered' : outcome;
      } catch (error) {
        if (
          error instanceof ApplicationError &&
          error.code === 'conflict' &&
          error.message === 'revision_conflict' &&
          attempt < DELIVER_CONFLICT_MAX_ATTEMPTS - 1
        ) {
          continue;
        }
        throw error;
      }
    }
    throw new ApplicationError('conflict', 'revision_conflict');
  }

  function deliver(
    context: RequestContext,
    taskId: string,
  ): Promise<HumanTaskNoticeDeliveryResult> {
    const key = `${dataScopeKey(context.scope)}:${context.principalId}:${taskId}`;
    const existing = inFlight.get(key);
    if (existing) return existing;
    const work = deliverOnce(context, taskId).finally(() => {
      if (inFlight.get(key) === work) inFlight.delete(key);
    });
    inFlight.set(key, work);
    return work;
  }

  async function createTask(
    context: RequestContext,
    input: HostTaskCreationInput,
  ): Promise<HostTaskCreationResult> {
    const { origin, userTaskAction, ...taskFields } = input;
    const isHumanTask = taskFields.worker === 'human';
    const shouldSyncToMain =
      isHumanTask &&
      !userTaskAction &&
      origin?.goalSession === true &&
      origin.trigger?.kind !== 'human';
    const shouldPersistMainCreationReceipt =
      isHumanTask &&
      !userTaskAction &&
      Boolean(origin) &&
      origin?.goalSession !== true &&
      origin?.trigger?.kind !== 'human';

    let pendingNotice: PendingHumanTaskNoticeInput | undefined;
    let prepareFailed = false;
    if (shouldSyncToMain) {
      let resolvedDueAt: string | null = null;
      if (taskFields.dueAt) {
        try {
          resolvedDueAt = resolveTaskTime(taskFields.dueAt);
        } catch (error) {
          if (error instanceof RangeError) {
            throw new ApplicationError('invalid_request', '时间或时区无效');
          }
          throw error;
        }
      }
      try {
        pendingNotice = await prepare(context, {
          title: taskFields.title,
          description: taskFields.description,
          dueAt: resolvedDueAt,
          owner: taskFields.owner,
        });
      } catch (error) {
        prepareFailed = true;
        options.onError?.(error);
      }
    }

    const created = await operations.createTask(context, {
      ...taskFields,
      ...(pendingNotice ? { pendingNotice } : {}),
      ...(shouldPersistMainCreationReceipt
        ? {
            creationReceipt: {
              principalId: context.principalId,
              conversationId: origin!.conversationId,
              runId: origin!.runId,
            },
          }
        : {}),
    });
    if (created.status !== 'created') return created;

    let deliveryOutcome: HumanTaskNoticeDeliveryResult | 'failed' | undefined;
    if (shouldSyncToMain) {
      try {
        deliveryOutcome = await deliver(context, created.task.taskId);
      } catch (error) {
        deliveryOutcome = 'failed';
        options.onError?.(error);
      }
    }

    const isMainBackground =
      Boolean(origin) && origin?.goalSession !== true && origin?.trigger?.kind !== 'human';
    const mainNotice: HumanTaskMainNoticeStatus | undefined =
      created.task.worker === 'human' && !userTaskAction
        ? deliveryOutcome === 'delivered'
          ? 'synced'
          : deliveryOutcome === 'failed' || (prepareFailed && deliveryOutcome === 'skipped')
            ? 'sync_failed'
            : deliveryOutcome === 'skipped'
              ? 'skipped'
              : isMainBackground
                ? 'main_background_pending'
                : undefined
        : undefined;

    return {
      ...created,
      ...(mainNotice ? { mainNotice } : {}),
    };
  }

  async function resume(context: RequestContext): Promise<void> {
    const pendingIds: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await storage.transaction(context, (tx) =>
        tx.list<PendingHumanTaskNoticeMarker>(HUMAN_TASK_NOTICES_PENDING_COLLECTION, {
          limit: 100,
          ...(cursor ? { cursor } : {}),
        }),
      );
      for (const row of page.items) {
        if (row.value.principalId === context.principalId) {
          pendingIds.push(row.value.taskId);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    for (const taskId of pendingIds) {
      try {
        await deliver(context, taskId);
      } catch (error) {
        options.onError?.(error);
      }
    }
    try {
      await pruneDeliveredNotices(context);
    } catch (error) {
      options.onError?.(error);
    }
  }

  async function pruneDeliveredNotices(context: RequestContext): Promise<void> {
    const cutoffMs = now().getTime() - retentionMs;
    let cursor: string | undefined;
    for (let pages = 0; pages < HUMAN_TASK_NOTICE_PRUNE_MAX_PAGES; pages++) {
      const nextCursor = await storage.transaction(context, async (tx) => {
        const page = await tx.list<HumanTaskNoticeRecord>(HUMAN_TASK_NOTICES_COLLECTION, {
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        for (const row of page.items) {
          const record = row.value;
          if (record.principalId !== context.principalId) continue;
          if (record.status !== 'delivered') continue;
          const settledAt = Date.parse(record.deliveredAt ?? record.createdAt);
          if (!Number.isFinite(settledAt) || settledAt >= cutoffMs) continue;
          await tx.delete(HUMAN_TASK_NOTICES_COLLECTION, row.id);
        }
        return page.nextCursor;
      });
      if (!nextCursor) break;
      cursor = nextCursor;
    }
  }

  return {
    createTask,
    prepare,
    deliver,
    resume,
    isIdle: () => inFlight.size === 0,
    async drain() {
      await Promise.allSettled([...inFlight.values()]);
    },
  };
}
