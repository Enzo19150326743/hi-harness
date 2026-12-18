import { observeGoalEffect } from './mutation-effects.js';
import {
  ApplicationError,
  dataScopeKey,
  type RequestContext,
  type TaskConfirmationReceipt,
  type TaskConfirmationReply,
} from '@hi-harness/contracts';
import type { SqliteStorageHandle } from '@hi-harness/storage';
import type { ConversationService } from '@hi-harness/conversations';
import { createPromptService } from '@hi-harness/prompts';

/** A persisted user decision and its resume intent are committed together by TaskStore. */
export function createTaskConfirmationService(
  storage: Pick<SqliteStorageHandle, 'tasks' | 'goals'>,
  conversations: Pick<ConversationService, 'goal' | 'get' | 'deliver'>,
  options: {
    afterChange?(context: RequestContext, taskId: string, goalId: string | null): Promise<void>;
    onPending?(context: RequestContext, confirmationId: string, retry: () => Promise<void>): void;
  } = {},
) {
  const prompts = createPromptService();
  const owner = (context: RequestContext) =>
    JSON.stringify([dataScopeKey(context.scope), context.principalId]);
  const identity = (context: RequestContext, receipt: TaskConfirmationReceipt) =>
    JSON.stringify([owner(context), receipt.confirmationId]);
  const deliveries = new Map<string, Promise<TaskConfirmationReceipt>>();
  const dispatching = new Set<string>();
  const recovering = new Map<string, { next?: RequestContext }>();

  async function send(context: RequestContext, receipt: TaskConfirmationReceipt) {
    let conversationId = receipt.conversationId;
    if (receipt.goalId) {
      const goal = await storage.goals.get(context.scope, receipt.goalId);
      if (!goal || goal.ownerPrincipalId !== context.principalId || goal.state !== 'active')
        return receipt;
      conversationId = (
        await conversations.goal(context, { goalId: goal.goalId, title: goal.title })
      ).conversationId;
    }
    if (!conversationId) throw new Error('Task has no owner conversation');
    await conversations.get(context, conversationId);
    const text = (
      await prompts.render({
        id: 'conversation.task-confirmation',
        version: '1.5.0',
        variables: { receipt: JSON.stringify(receipt) },
      })
    ).text;
    // For an active platform turn this can wait on a native steering receipt.
    dispatching.add(identity(context, receipt));
    await conversations.deliver(context, {
      conversationId,
      clientMessageId: `task-confirmation:${receipt.confirmationId}`,
      wake: 'now',
      text,
      displayText: `任务「${receipt.taskTitle}」：${receipt.decision === 'approve' ? '确认并继续' : '反馈并调整'}${receipt.feedback ? `\n${receipt.feedback}` : ''}`,
      sourceRef: `task-confirmation:${receipt.taskId}`,
      trigger: {
        kind: 'platform',
        sourceId: `task-confirmation:${receipt.confirmationId}`,
        summary: `用户已答复任务「${receipt.taskTitle}」`,
      },
    });
    // deliver owns in-flight uncertainty and deduplication. Never create a second message identity.
    await storage.tasks.markConfirmationDelivered(context.scope, receipt.confirmationId);
    return { ...receipt, delivery: 'delivered' as const };
  }

  function deliver(context: RequestContext, receipt: TaskConfirmationReceipt) {
    const key = identity(context, receipt);
    const active = deliveries.get(key);
    if (active) return active;
    const work = (async () => {
      try {
        // A timer and a startup scan can outlive another successful attempt.
        const current = await storage.tasks.getConfirmationReceipt(
          context.scope,
          receipt.confirmationId,
          context.principalId,
        );
        if (!current) throw new ApplicationError('not_found', 'Confirmation not found');
        if (current.delivery === 'delivered') return current;
        return await send(context, current);
      } catch (error) {
        options.onPending?.(context, receipt.confirmationId, async () => {
          await deliver(context, receipt);
        });
        throw error;
      }
    })().finally(() => {
      dispatching.delete(key);
      deliveries.delete(key);
    });
    deliveries.set(key, work);
    return work;
  }

  async function recover(context: RequestContext) {
    const pending = await storage.tasks.pendingConfirmations(context.scope, context.principalId);
    // Retain the ledger order within a destination while unrelated conversations
    // can make progress even if one delivery stalls.
    const groups = new Map<string, TaskConfirmationReceipt[]>();
    for (const item of pending) {
      const key = item.goalId ? 'goal:' + item.goalId : 'conversation:' + item.conversationId;
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
    const queue = groups.values();
    const errors: unknown[] = [];
    const worker = async () => {
      for (const group of queue) {
        for (const receipt of group) {
          // Authentication also flushes. Do not hold an unrelated HTTP request
          // behind a live send unless its successor here needs ordered delivery.
          if (receipt === group.at(-1) && dispatching.has(identity(context, receipt))) continue;
          try {
            await deliver(context, receipt);
          } catch (error) {
            if (!options.onPending) errors.push(error);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, groups.size) }, worker));
    if (errors.length) throw errors[0];
  }

  return {
    async respond(context: RequestContext, taskId: string, reply: TaskConfirmationReply) {
      const task = await storage.tasks.get(context.scope, taskId);
      if (!task) throw new ApplicationError('not_found', 'Task not found');
      if (task.goalId) {
        const goal = await storage.goals.get(context.scope, task.goalId);
        if (!goal || goal.ownerPrincipalId !== context.principalId)
          throw new ApplicationError('not_found', 'Task not found');
      } else if (task.conversationId) await conversations.get(context, task.conversationId);
      const result = await storage.tasks.respondConfirmation(context.scope, {
        ...reply,
        taskId,
        principalId: context.principalId,
      });
      if (result.status === 'invalid_input')
        throw new ApplicationError('invalid_request', 'confirmation_input_required');
      if (result.status !== 'saved')
        throw new ApplicationError(
          result.status === 'invalid_transition' ? 'conflict' : result.status,
          result.status,
        );
      // Saving succeeded. Delivery recovery uses the persisted intent, not another user submission.
      if (result.receipt.delivery === 'delivered') return result.receipt;
      const afterChange = options.afterChange;
      if (afterChange)
        await observeGoalEffect(context, taskId, 'confirmation_changed', () =>
          afterChange(context, taskId, result.receipt.goalId),
        );
      try {
        return await deliver(context, result.receipt);
      } catch {
        return result.receipt;
      }
    },
    async flush(context: RequestContext) {
      const key = owner(context);
      const active = recovering.get(key);
      if (active) {
        // A concurrent wake requests a fresh pass without waiting on a busy executor.
        active.next = context;
        return;
      }
      const scan: { next?: RequestContext } = { next: context };
      recovering.set(key, scan);
      try {
        while (scan.next) {
          const current = scan.next;
          delete scan.next;
          await recover(current);
        }
      } finally {
        recovering.delete(key);
      }
    },
  };
}
