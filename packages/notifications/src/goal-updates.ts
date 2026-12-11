import {
  type GoalProgress,
  type GoalUpdate,
  type Page,
  type RequestContext,
} from '@hi-harness/contracts';
import type { SqliteStorageHandle } from '@hi-harness/storage';

/** 动态即 progress；这里只做 GoalUpdate 视图映射，存储统一在 progress 表。 */
function toUpdate(progress: GoalProgress): GoalUpdate {
  return {
    updateId: progress.progressId,
    goalId: progress.subject.id,
    goalTitle: progress.subjectTitle ?? '',
    title: progress.summary,
    content: progress.content,
    evidenceRefs: [...progress.evidenceRefs],
    notifyMain: true,
    ...(progress.card ? { card: { ...progress.card, metrics: [...progress.card.metrics] } } : {}),
    conversationId: '',
    runId: progress.runId ?? '',
    publishedAt: progress.recordedAt,
  };
}

export function createGoalUpdateService(deps: { storage: SqliteStorageHandle }) {
  return {
    async list(context: RequestContext, cursor?: string): Promise<Page<GoalUpdate>> {
      const page = await deps.storage.goalProgress.feed(context.scope, context.principalId, {
        limit: 30,
        ...(cursor ? { cursor } : {}),
      });
      return {
        items: page.items.map(toUpdate),
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      };
    },
  };
}
export type GoalUpdateService = ReturnType<typeof createGoalUpdateService>;
