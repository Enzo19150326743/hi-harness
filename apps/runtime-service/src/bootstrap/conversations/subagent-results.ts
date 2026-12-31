import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ApplicationError, dataScopeKey, type RequestContext } from '@hi-harness/contracts';
import type { ConversationService } from '@hi-harness/conversations';
import type { ConfiguredRuntimeHost, RuntimeSubagentActivity } from '@hi-harness/runtime';
import type { SqliteStorageHandle, StorageTransaction } from '@hi-harness/storage';
type RunResult = NonNullable<Awaited<ReturnType<ConfiguredRuntimeHost['readSubagentResult']>>>;
import { writePrivateTextFile } from '@hi-harness/fs';
import { createPromptService } from '@hi-harness/prompts';
import { pendingChildren } from './subagent-pending.js';
import type { StoredRecord } from '@hi-harness/storage';

type RecordValue = {
  activity: RuntimeSubagentActivity;
  context: RequestContext;
  pending: boolean;
  lastDeliveredRunId?: string;
  // The checkpoint for native reads advances independently from queue acknowledgement.
  capturedActivity?: string;
  capturedTurn?: string;
  capturedParent?: string;
  sequence?: number;
  result?: RunResult;
  resultPath?: string;
  suppressed?: string;
};
type Receipt = {
  thread: string;
  activity: RuntimeSubagentActivity;
  context: RequestContext;
  result: RunResult;
  path: string;
};
const outbox = 'runtime-subagent-deliveries';
const collection = 'runtime-subagent-results';
const baseRetryDelayMs = 5_000;
const maxRetryDelayMs = 60_000;
const retryAt = (attempts: number) =>
  attempts < 2 ? 0 : Date.now() + Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** (attempts - 2));
const contextKey = (context: RequestContext) =>
  JSON.stringify([dataScopeKey(context.scope), context.principalId, context.delegationRef ?? null]);
const queueKey = (context: RequestContext) =>
  JSON.stringify([dataScopeKey(context.scope), context.principalId]);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

type Entry = { id: string; value: Receipt };
async function appendReceipt(
  tx: StorageTransaction,
  current: RecordValue,
  receipt: Receipt,
  batch?: Entry[],
) {
  if (receipt.result.nativeId === (current.capturedTurn ?? current.lastDeliveredRunId))
    return current;
  const sequence = (current.sequence ?? 0) + 1;
  const entry = await tx.put<Receipt>(outbox, {
    id: receipt.thread + '-' + String(sequence).padStart(16, '0'),
    expectedRevision: null,
    value: receipt,
  });
  batch?.push(entry);
  return {
    ...current,
    pending: true,
    sequence,
    capturedTurn: receipt.result.nativeId,
    ...(receipt.activity.parentRunId ? { capturedParent: receipt.activity.parentRunId } : {}),
  };
}

/** 读写共用宿主身份分区，保持已有结果文件路径不变。 */
export function subagentResultDirectory(directory: string, context: RequestContext): string {
  return join(directory, digest(contextKey(context)));
}

/** Receipts outlive the parent Run; the existing conversation queue owns execution and dedup. */
export function createSubagentResults(options: {
  storage: SqliteStorageHandle;
  runtimes: Pick<ConfiguredRuntimeHost, 'readSubagentResult'> &
    Partial<Pick<ConfiguredRuntimeHost, 'historyRoute'>> & {
      /** Undefined for latest-only drivers, null while history is unverified. */
      readSubagentResultsSince?(
        context: RequestContext,
        profileId: string,
        childThreadId: string,
        afterNativeId: string,
        options?: { nativeSession?: boolean; parentThreadId?: string },
      ): Promise<RunResult[] | { status: 'gap'; latestNativeId: string } | null | undefined>;
    };
  conversations: ConversationService;
  directory: string;
  modelUsage?: Pick<import('@hi-harness/model-usage').ModelUsageService, 'record'>;
  onError(error: unknown): void;
}) {
  const deliveryRetries = new Map<string, { attempts: number; next: number }>();
  const contexts = new Map<string, RequestContext>();
  const observations = new Set<Promise<void>>();
  const draining = new Map<string, Promise<void>>();
  type Retry = { revision: number; attempts: number; nextRetryAt: number };
  const retryScopes = new Map<string, Map<string, Retry>>();
  function retriesFor(key: string) {
    let retries = retryScopes.get(key);
    if (!retries) {
      retries = new Map();
      retryScopes.set(key, retries);
    }
    return retries;
  }
  const pending = pendingChildren<RecordValue>(options.storage, collection);
  let closed = false;
  const { storage, runtimes, conversations } = options;
  // Store each observed terminal turn before attempting conversation admission.
  // A sequence key gives FIFO order inside one thread, independent of native ID order.
  async function capture(
    row: StoredRecord<RecordValue>,
    latest: RunResult,
    nativeSession: boolean,
  ) {
    const { id: thread, value: record } = row;
    const { context: origin, activity, capturedTurn } = record;
    let results = [latest];
    if (
      capturedTurn &&
      record.capturedParent === activity.parentRunId &&
      runtimes.readSubagentResultsSince
    ) {
      const history = await runtimes.readSubagentResultsSince(
        origin,
        activity.profileId,
        activity.childThreadId,
        capturedTurn,
        nativeSession
          ? { nativeSession: true, parentThreadId: activity.parentThreadId }
          : undefined,
      );
      // The runtime can expose this method even for a latest-only driver.
      if (history === null) throw new Error('Unconfirmed subagent history');
      if (Array.isArray(history)) {
        if (history.at(-1)?.nativeId !== latest.nativeId)
          throw new Error('Unconfirmed subagent history');
        const seen = new Set([capturedTurn]);
        for (const item of history) {
          if (!item.nativeId || seen.has(item.nativeId) || item.status === 'unknown')
            throw new Error('Ambiguous subagent history');
          seen.add(item.nativeId);
        }
        results = history;
      } else if (history !== undefined) {
        // Never replay an unanchored suffix. Require the same terminal ID on both reads.
        if (history.status !== 'gap' || history.latestNativeId !== latest.nativeId)
          throw new Error('Unconfirmed subagent history');
        options.onError(new Error('Subagent history gap: capturing only the latest result'));
      }
    }
    return storage.transaction(origin, async (tx) => {
      const batch: Entry[] = [];
      const current = await tx.get<RecordValue>(collection, thread);
      if (!current) return batch;
      // Native reads target the child thread, not a specific parent run. If ownership
      // changed during the read, leave the checkpoint untouched for the new parent.
      if (!record.result && current.value.activity.parentRunId !== activity.parentRunId)
        return batch;
      let value = current.value;
      for (const result of results) {
        const path =
          record.resultPath ??
          join(
            subagentResultDirectory(options.directory, origin),
            digest(thread + result.nativeId) + '.md',
          );
        value = await appendReceipt(
          tx,
          value,
          { thread, activity, context: origin, result, path },
          batch,
        );
      }
      // OpenCode can reuse a completion ID after a new running notification.
      // Keep the older receipt, but only mark the observation we actually read as captured.
      if (current.revision === row.revision)
        value = { ...value, capturedActivity: activity.activityId };
      await tx.put(collection, { id: thread, expectedRevision: current.revision, value });
      return batch;
    });
  }

  async function deliver(context: RequestContext, blocked: Set<string>, entries: readonly Entry[]) {
    for (const item of entries) {
      if (closed) return;
      const { thread, activity, context: origin, result, path } = item.value;
      if (origin.principalId !== context.principalId || blocked.has(thread)) continue;
      const retryKey = JSON.stringify([queueKey(context), item.id]);
      const retry = deliveryRetries.get(retryKey);
      if (retry && retry.next > Date.now()) {
        blocked.add(thread);
        continue;
      }
      try {
        const parent = await conversations
          .get(origin, activity.conversationId)
          .catch((error: unknown) => {
            if (error instanceof ApplicationError && error.code === 'not_found') return null;
            throw error;
          });
        if (!parent) {
          deliveryRetries.delete(retryKey);
          continue;
        }

        const goal = parent.goalId ? await storage.goals.get(origin.scope, parent.goalId) : null;
        if (goal?.state === 'paused') {
          blocked.add(thread);
          continue;
        }
        let suppressed = goal && goal.state !== 'active' ? 'goal_inactive' : undefined;
        if (
          activity.parentRunId &&
          (await conversations.getRun(origin, activity.parentRunId)).state === 'cancelled'
        )
          suppressed = 'parent_cancelled';
        // The receipt is the source of truth if a result file was lost during shutdown.
        await writePrivateTextFile(
          path,
          result.text || `Subagent ${result.status}; no final text.\n`,
        );
        // Native history confirms the child turn but does not report its usage.
        await options.modelUsage?.record(origin, {
          id: 'subagent:' + digest(JSON.stringify([activity.childThreadId, result.nativeId])),
          scenario:
            parent.purpose === 'goal'
              ? 'goal_chat'
              : parent.purpose === 'history'
                ? 'side_chat'
                : 'main_chat',
          sessionId: parent.conversationId,
          title: parent.title,
          sequence: 1,
        });
        const id = 'subagent-' + digest(thread + result.nativeId);
        if (!suppressed)
          await conversations.deliver(origin, {
            conversationId: parent.conversationId,
            clientMessageId: id,
            wake: 'now',
            displayText: '',
            sourceRef: `subagent:${activity.childThreadId}:${result.nativeId}`,
            ...(activity.parentRunId ? { parentRunId: activity.parentRunId } : {}),
            trigger: {
              kind: 'platform',
              sourceId: id,
              summary: 'Background subagent returned a result',
            },
            text: (
              await createPromptService().render({
                id: 'runtime.subagent-result',
                version: '1.6.0',
                variables: {
                  status: result.status,
                  resultPath: path,
                  origin: activity.userRequested
                    ? 'Continuation of a direct user delegation'
                    : 'Background work result',
                },
              })
            ).text,
          });

        await storage.transaction(origin, async (tx) => {
          const current = await tx.get<RecordValue>(collection, thread);
          if (!current) throw new Error('Missing result owner');
          const latest =
            current.value.capturedTurn === result.nativeId &&
            current.value.capturedActivity === activity.activityId;
          await tx.put(collection, {
            id: thread,
            expectedRevision: current.revision,
            value: {
              ...current.value,
              lastDeliveredRunId: result.nativeId,
              ...(latest
                ? {
                    pending: false,
                    result,
                    resultPath: path,
                    ...(suppressed ? { suppressed } : {}),
                  }
                : {}),
            },
          });
          await tx.delete(outbox, item.id);
        });
        deliveryRetries.delete(retryKey);
      } catch (error) {
        const attempts = (retry?.attempts ?? 0) + 1;
        deliveryRetries.set(retryKey, { attempts, next: retryAt(attempts) });
        blocked.add(thread);
        options.onError(error);
      }
    }
  }

  async function replay(context: RequestContext, blocked: Set<string>) {
    let cursor: string | undefined;
    do {
      const page = await storage.transaction(context, (tx) =>
        tx.list<Receipt>(outbox, { limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      await deliver(context, blocked, page.items);
      cursor = page.nextCursor;
    } while (cursor && !closed);
  }
  async function drain(context: RequestContext) {
    if (closed) return;
    const key = queueKey(context);
    const generation = contexts.get(key);
    const retries = retriesFor(key);
    const existing = draining.get(key);
    if (existing) return existing;
    // A slow history read must not hold up already committed receipts. Keep the
    // failed heads for this pass so fresh results cannot overtake a blocked sibling turn.
    const blocked = new Set<string>();
    const work = (async () => {
      await replay(context, blocked);
      let cursor: string | undefined;
      let outstanding = false;
      const consume = async (rows: IterableIterator<StoredRecord<RecordValue>>) => {
        for (const row of rows) {
          if (closed) return;
          const record = row.value;
          if (!record.pending || record.context.principalId !== context.principalId) continue;
          if (record.capturedActivity === record.activity.activityId) continue;
          const backoff = retries.get(row.id);
          if (backoff && backoff.revision === row.revision && Date.now() < backoff.nextRetryAt) {
            outstanding = true;
            continue;
          }
          try {
            const origin = record.context;
            const parent = await conversations
              .get(origin, record.activity.conversationId)
              .catch((error: unknown) => {
                if (error instanceof ApplicationError && error.code === 'not_found') return null;
                throw error;
              });
            if (!parent) {
              retries.delete(row.id);
              continue;
            }
            const nativeSession =
              record.activity.nativeSession ??
              (parent.purpose === 'history'
                ? parent.historySession
                  ? true
                  : ((await runtimes.historyRoute?.(
                      origin,
                      record.activity.profileId,
                      record.activity.parentThreadId,
                    )) ?? 'native') === 'native'
                : false);
            let missingThread = false;
            const result =
              record.result ??
              (await runtimes
                .readSubagentResult(
                  origin,
                  record.activity.profileId,
                  record.activity.childThreadId,
                  nativeSession
                    ? { nativeSession: true, parentThreadId: record.activity.parentThreadId }
                    : undefined,
                )
                .catch((error: unknown) => {
                  if (error instanceof ApplicationError && error.code === 'not_found') {
                    missingThread = true;
                    return null;
                  }
                  throw error;
                }));
            if (missingThread) {
              const terminalActivity =
                record.activity.kind === 'completed' || record.activity.kind === 'interrupted';
              let parentActive = false;
              if (!terminalActivity && record.activity.parentRunId) {
                const parentTurn = await conversations
                  .getRun(origin, record.activity.parentRunId)
                  .catch((error: unknown) => {
                    if (error instanceof ApplicationError && error.code === 'not_found')
                      return null;
                    throw error;
                  });
                parentActive =
                  parentTurn !== null &&
                  (parentTurn.state === 'queued' || parentTurn.state === 'running');
              }
              if (!parentActive) {
                retries.delete(row.id);
                await storage.transaction(origin, async (tx) => {
                  const current = await tx.get<RecordValue>(collection, row.id);
                  if (current?.revision === row.revision)
                    await tx.put(collection, {
                      id: row.id,
                      expectedRevision: current.revision,
                      value: {
                        ...current.value,
                        pending: false,
                        suppressed: 'result_unavailable',
                      },
                    });
                });
                continue;
              }
              outstanding = true;
              continue;
            }
            if (!result || result.status === 'unknown') {
              retries.delete(row.id);
              outstanding = true;
              continue;
            }
            if (result.nativeId === (record.capturedTurn ?? record.lastDeliveredRunId)) {
              retries.delete(row.id);
              if (record.activity.kind === 'completed' || record.activity.kind === 'interrupted')
                await storage.transaction(origin, async (tx) => {
                  const current = await tx.get<RecordValue>(collection, row.id);
                  if (current?.revision === row.revision)
                    await tx.put(collection, {
                      id: row.id,
                      expectedRevision: current.revision,
                      value: { ...current.value, pending: false },
                    });
                });
              if (record.activity.kind !== 'completed' && record.activity.kind !== 'interrupted')
                outstanding = true;
              continue;
            }
            // Freeze ownership and payload before trying the conversation queue.
            const entries = await capture(row, result, nativeSession);
            await deliver(context, blocked, entries);
            retries.delete(row.id);
          } catch (error) {
            // One inaccessible child must not prevent other completed tasks from returning.
            const attempts = (backoff?.revision === row.revision ? backoff.attempts : 0) + 1;
            retries.set(row.id, {
              revision: row.revision,
              attempts,
              nextRetryAt: retryAt(attempts),
            });
            outstanding = true;
            options.onError(error);
          }
        }
      };
      const nextPage = pending.scan(context, key);
      do {
        const page = await nextPage(cursor);
        await pending.consume(page.items, consume);
        cursor = page.nextCursor;
      } while (cursor && !closed);
      if (blocked.size) outstanding = true;
      if (!outstanding && contexts.get(key) === generation) {
        contexts.delete(key);
        pending.idle(key);
      }
    })();
    draining.set(key, work);
    try {
      await work;
    } finally {
      draining.delete(key);
      if (!retries.size || !contexts.has(key)) retryScopes.delete(key);
    }
  }
  const timer = setInterval(() => {
    for (const context of contexts.values()) void drain(context).catch(options.onError);
  }, 5000);
  timer.unref();
  return {
    async observe(context: RequestContext, activity: RuntimeSubagentActivity) {
      if (closed) return;
      const key = queueKey(context);
      const id = digest(
        activity.profileId + ':' + activity.parentThreadId + ':' + activity.childThreadId,
      );
      const write = storage.transaction(context, async (tx) => {
        const existing = await tx.get<RecordValue>(collection, id);
        if (existing && existing.value.context.principalId !== context.principalId)
          throw new ApplicationError('forbidden', 'Subagent owner mismatch');
        const parentRunId = activity.parentRunId ?? existing?.value.activity.parentRunId;
        if (
          existing?.value.activity.activityId === activity.activityId &&
          existing.value.activity.parentRunId === parentRunId
        )
          return;
        // Upgrade a pending receipt from the previous single-slot format before replacing it.
        let prior = existing?.value;
        if (prior?.pending && prior.result && prior.resultPath && !prior.capturedTurn) {
          prior = await appendReceipt(tx, prior, {
            thread: id,
            context: prior.context,
            activity: prior.activity,
            result: prior.result,
            path: prior.resultPath,
          });
        }
        await tx.put(collection, {
          id,
          expectedRevision: existing?.revision ?? null,
          value: {
            context: existing?.value.context ?? context,
            activity: {
              ...activity,
              userRequested:
                activity.userRequested ?? existing?.value.activity.userRequested ?? false,
              ...(activity.nativeSession || existing?.value.activity.nativeSession
                ? { nativeSession: true }
                : {}),
              ...(parentRunId ? { parentRunId } : {}),
            },
            pending: true,
            ...(prior?.sequence
              ? {
                  sequence: prior.sequence,
                  capturedTurn: prior.capturedTurn,
                  ...(prior.capturedParent ? { capturedParent: prior.capturedParent } : {}),
                }
              : {}),
            ...(existing?.value.lastDeliveredRunId
              ? { lastDeliveredRunId: existing.value.lastDeliveredRunId }
              : {}),
          },
        });
      });
      const work = write.then(async () => {
        // A closing bridge leaves the committed row for the next cold scan.
        if (closed) return;
        contexts.set(key, structuredClone(context));
        pending.observe(key, id);
        if (activity.kind === 'completed' || activity.kind === 'interrupted') await drain(context);
      });
      observations.add(work);
      try {
        await work;
      } finally {
        observations.delete(work);
      }
    },
    async resume(context: RequestContext) {
      if (closed) return;
      contexts.set(queueKey(context), structuredClone(context));
      await drain(context);
    },
    isIdle() {
      return observations.size === 0 && contexts.size === 0 && draining.size === 0;
    },
    async close() {
      closed = true;
      clearInterval(timer);
      await Promise.allSettled([...observations, ...draining.values()]);
      pending.close();
      retryScopes.clear();
      contexts.clear();
    },
  };
}
