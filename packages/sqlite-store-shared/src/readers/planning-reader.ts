import { prepareCached } from '../stmt-cache.js';
import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  ApplicationError,
  assertDataScope,
  type DataScope,
  type GoalProgress,
  type GoalSession,
  type Page,
  type PageQuery,
  type Task,
  type TaskConfirmationReceipt,
  type TaskGroupCount,
  type TaskOwner,
} from '@hi-harness/contracts';
import type {
  GoalRecord,
  GoalStorageScope,
  ListStoredGoalsQuery,
  ListStoredTasksQuery,
  PlanningBackendReader,
  TaskTiming,
} from '@hi-harness/storage';

type Row = Record<string, SQLOutputValue>;

function scopeValues(scope: DataScope): [string, string, string] {
  assertDataScope(scope);
  return [scope.tenantId, scope.accountId, scope.agentId];
}

function operationGoalId(scope: GoalStorageScope, owner: string, operationId: string): string {
  return createHash('sha256')
    .update(JSON.stringify([scopeValues(scope), owner, operationId]))
    .digest('hex');
}

const GOAL_SELECT = `SELECT g.*, s.goal_session_id FROM goals g
  JOIN goal_sessions s ON s.goal_id = g.goal_id`;

function goalFromRow(row: Row): GoalRecord {
  return {
    scope: {
      tenantId: String(row['tenant_id']),
      accountId: String(row['account_id']),
      agentId: String(row['agent_id']),
    },
    goalId: String(row['goal_id']),
    goalSessionId: String(row['goal_session_id']),
    ownerPrincipalId: String(row['owner_principal_id']),
    homeConversationId: String(row['home_conversation_id']),
    title: String(row['title']),
    description: String(row['description']),
    kind: row['kind'] as GoalRecord['kind'],
    domain: row['domain'] as string | null,
    doneWhen: JSON.parse(String(row['done_when'])) as string[],
    rules: JSON.parse(String(row['rules_json'])) as string[],
    state: row['state'] as GoalRecord['state'],
    revision: Number(row['revision']),
    generation: Number(row['generation']),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

const VISIBLE_TASKS = `(t.goal_id IS NULL OR EXISTS (SELECT 1 FROM goals g WHERE g.goal_id=t.goal_id
  AND g.tenant_id=t.tenant_id AND g.account_id=t.account_id AND g.agent_id=t.agent_id AND g.owner_principal_id=?))`;

const BLOCKED_BY_EXPR = `(SELECT json_group_array(d.value) FROM json_each(t.depends_on) d
  JOIN tasks p ON p.task_id = d.value WHERE p.state <> 'done')`;

const TASK_SELECT = `SELECT t.*, ${BLOCKED_BY_EXPR} AS blocked_by FROM tasks t
  WHERE t.tenant_id = ? AND t.account_id = ? AND t.agent_id = ?`;

const BOARD_ORDER = `ORDER BY t.state IN ('done','closed'), t.worker <> 'human', t.created_at DESC, t.task_id DESC`;

function taskFromRow(row: Row): Task {
  return {
    taskId: String(row['task_id']),
    goalId: row['goal_id'] === null ? null : String(row['goal_id']),
    conversationId: row['conversation_id'] === null ? null : String(row['conversation_id']),
    worker: row['worker'] as Task['worker'],
    title: String(row['title']),
    description: String(row['description']),
    doneWhen: JSON.parse(String(row['done_when'])) as string[],
    dependsOn: JSON.parse(String(row['depends_on'])) as string[],
    blockedBy: JSON.parse(String(row['blocked_by'])) as string[],
    checkAt: row['check_at'] === null ? null : String(row['check_at']),
    dueAt: row['due_at'] === null ? null : String(row['due_at']),
    state: row['state'] as Task['state'],
    confirmation: row['confirmation']
      ? (JSON.parse(String(row['confirmation'])) as NonNullable<Task['confirmation']>)
      : null,
    revision: Number(row['revision']),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

function listTasksQuery(
  database: DatabaseSync,
  scope: [string, string, string],
  query: ListStoredTasksQuery,
): Page<Task> {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
    throw new RangeError('Task list limit must be between 1 and 100');
  }
  const where = ['1 = 1'];
  const params: (string | number)[] = [];
  if (query.visibleToPrincipal !== undefined) {
    where.push(VISIBLE_TASKS);
    params.push(query.visibleToPrincipal);
  }
  if (query.goalId !== undefined) {
    where.push('t.goal_id = ?');
    params.push(query.goalId);
  }
  if (query.conversationOwnedOnly) where.push('t.conversation_id IS NOT NULL');
  if (query.conversationId !== undefined) {
    where.push('t.conversation_id = ?');
    params.push(query.conversationId);
  }
  if (query.unfinished) where.push("t.state NOT IN ('done','closed')");
  if (query.needsMe) {
    where.push(
      "(t.state='awaiting_confirmation' OR (t.worker='human' AND t.state IN ('open','in_progress')))",
    );
  }
  if (query.worker) {
    where.push('t.worker = ?');
    params.push(query.worker);
  }
  if (query.state) {
    where.push('t.state = ?');
    params.push(query.state);
  }
  const groupFilter = query.groupTotals
    ? { where: where.join(' AND '), params: [...params] }
    : undefined;
  if (query.cursor !== undefined) {
    const parts = query.cursor.split('\n');
    const [state, worker, createdAt, taskId] = parts;
    if (
      parts.length !== 4 ||
      (state !== 'open' &&
        state !== 'in_progress' &&
        state !== 'awaiting_confirmation' &&
        state !== 'done' &&
        state !== 'closed') ||
      (worker !== 'human' && worker !== 'agent') ||
      !createdAt ||
      !Number.isFinite(Date.parse(createdAt)) ||
      !taskId
    ) {
      throw new ApplicationError(
        'invalid_request',
        'Invalid task list cursor. Omit cursor for the first page; otherwise use the returned nextCursor unchanged.',
      );
    }
    const done = `(t.state IN ('done','closed'))`;
    const machine = `(t.worker <> 'human')`;
    where.push(`(${done} > ? OR (${done} = ? AND (${machine} > ? OR (${machine} = ? AND
      (t.created_at < ? OR (t.created_at = ? AND t.task_id < ?))))))`);
    const d = state === 'done' || state === 'closed' ? 1 : 0;
    const m = worker === 'human' ? 0 : 1;
    params.push(d, d, m, m, createdAt, createdAt, taskId);
  }
  const rows = prepareCached(
    database,
    `${TASK_SELECT} AND ${where.join(' AND ')} ${BOARD_ORDER} LIMIT ?`,
  ).all(...scope, ...params, query.limit + 1);
  const items: (Task & { groupCount?: number })[] = rows.slice(0, query.limit).map(taskFromRow);
  if (groupFilter && items.length) {
    const owners = [...new Set(items.map((task) => task.goalId))];
    const counts = prepareCached(
      database,
      `SELECT t.goal_id,COUNT(*) AS n FROM tasks t
      WHERE t.tenant_id=? AND t.account_id=? AND t.agent_id=? AND ${groupFilter.where}
      AND (t.goal_id IN (SELECT value FROM json_each(?)) OR (t.goal_id IS NULL AND ?=1))
      GROUP BY t.goal_id`,
    ).all(...scope, ...groupFilter.params, JSON.stringify(owners), Number(owners.includes(null)));
    const totals = new Map(counts.map((row) => [row['goal_id'], Number(row['n'])]));
    for (const task of items) task.groupCount = totals.get(task.goalId)!;
  }
  const last = items[items.length - 1];
  return rows.length > query.limit && last
    ? { items, nextCursor: [last.state, last.worker, last.createdAt, last.taskId].join('\n') }
    : { items };
}

const PROGRESS_SCOPE_WHERE = 'p.tenant_id = ? AND p.account_id = ? AND p.agent_id = ?';
const PROGRESS_SUBJECT_WHERE = 'p.subject_type = ? AND p.subject_id = ?';

function progressFromRow(row: Row, legacy = false): GoalProgress {
  return {
    progressId: String(row['progress_id']),
    subject: { type: 'goal', id: String(row['subject_id']) },
    summary: String(row['summary']),
    content: String(row['content']),
    recordedAt: String(row['recorded_at']),
    actor: {
      type: row['actor_type'] as GoalProgress['actor']['type'],
      id: String(row['actor_id']),
    },
    ...(row['run_id'] === null ? {} : { runId: String(row['run_id']) }),
    evidenceRefs: JSON.parse(String(row['evidence_refs'])) as GoalProgress['evidenceRefs'],
    ...(row['card_json'] === null
      ? {}
      : { card: JSON.parse(String(row['card_json'])) as NonNullable<GoalProgress['card']> }),
    ...(legacy ? { legacy: true as const } : {}),
    ...(row['subject_title'] === undefined || row['subject_title'] === null
      ? {}
      : { subjectTitle: String(row['subject_title']) }),
  };
}

function parseProgressCursor(value: string): number {
  let cursor: unknown;
  try {
    cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new ApplicationError('invalid_request', 'Invalid progress cursor');
  }
  if (!Array.isArray(cursor) || cursor.length !== 1 || !Number.isSafeInteger(cursor[0])) {
    throw new ApplicationError('invalid_request', 'Invalid progress cursor');
  }
  return cursor[0] as number;
}

function progressPage(
  database: DatabaseSync,
  table: 'progress' | 'progress_legacy',
  scope: GoalStorageScope,
  condition: string,
  conditionValues: readonly string[],
  query: PageQuery,
  withTitle = false,
): Page<GoalProgress> {
  if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
    throw new RangeError('Progress list limit must be between 1 and 100');
  }
  const seq = query.cursor === undefined ? null : parseProgressCursor(query.cursor);
  const select = withTitle
    ? `SELECT p.*, g.title AS subject_title FROM ${table} p
       LEFT JOIN goals g ON p.subject_type = 'goal' AND g.goal_id = p.subject_id`
    : `SELECT * FROM ${table} p`;
  const cursorCondition = seq === null ? '' : ' AND p.seq < ?';
  const rows = prepareCached(
    database,
    `${select} WHERE ${PROGRESS_SCOPE_WHERE} AND ${condition}${cursorCondition} ORDER BY p.seq DESC LIMIT ?`,
  ).all(...scopeValues(scope), ...conditionValues, ...(seq === null ? [] : [seq]), query.limit + 1);
  const items = rows
    .slice(0, query.limit)
    .map((row) => progressFromRow(row, table === 'progress_legacy'));
  const lastSeq = rows[Math.min(rows.length, query.limit) - 1]?.['seq'];
  return rows.length > query.limit && typeof lastSeq === 'number'
    ? { items, nextCursor: Buffer.from(JSON.stringify([lastSeq])).toString('base64url') }
    : { items };
}

export type PlanningDbResolver = (scope: DataScope) => DatabaseSync | null;

/**
 * Shared SQLite `PlanningBackendReader` covering `goals`, `tasks`, and `goalProgress`
 * parameterized by `DatabaseSync` (single v1 DB or per-PA `pa-main.sqlite` resolver).
 */
export function createSqlitePlanningReader(
  dbOrResolver: DatabaseSync | PlanningDbResolver,
): PlanningBackendReader {
  const resolveDb: PlanningDbResolver =
    typeof dbOrResolver === 'function' ? dbOrResolver : () => dbOrResolver;

  return {
    async getGoal(scope: GoalStorageScope, goalId: string): Promise<GoalRecord | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `${GOAL_SELECT} WHERE g.tenant_id = ? AND g.account_id = ? AND g.agent_id = ? AND g.goal_id = ?`,
      ).get(...scopeValues(scope), goalId);
      return row ? goalFromRow(row) : null;
    },

    async getGoalBySession(
      scope: GoalStorageScope,
      goalSessionId: string,
    ): Promise<GoalRecord | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `${GOAL_SELECT} WHERE g.tenant_id = ? AND g.account_id = ? AND g.agent_id = ? AND s.goal_session_id = ?`,
      ).get(...scopeValues(scope), goalSessionId);
      return row ? goalFromRow(row) : null;
    },

    async getGoalByOperation(
      scope: GoalStorageScope,
      owner: string,
      operationId: string,
    ): Promise<GoalRecord | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `${GOAL_SELECT} WHERE g.tenant_id = ? AND g.account_id = ? AND g.agent_id = ? AND g.goal_id = ?`,
      ).get(...scopeValues(scope), operationGoalId(scope, owner, operationId));
      return row ? goalFromRow(row) : null;
    },

    async listGoals(
      scope: GoalStorageScope,
      query: ListStoredGoalsQuery,
    ): Promise<Page<GoalRecord>> {
      if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
        throw new RangeError('Goal list limit must be an integer between 1 and 100');
      }
      const states = query.filter?.states ?? 'all';
      if (states !== 'all' && states.length === 0) {
        throw new Error('State filter must not be empty');
      }
      const db = resolveDb(scope);
      if (!db) return { items: [] };
      const rows = prepareCached(
        db,
        `${GOAL_SELECT}
        WHERE g.tenant_id = ? AND g.account_id = ? AND g.agent_id = ? AND g.goal_id > ?
          ${query.visibleToPrincipal === undefined ? '' : 'AND g.owner_principal_id = ?'}
          AND (? IS NULL OR g.state IN (SELECT value FROM json_each(?)))
        ORDER BY g.goal_id LIMIT ?`,
      ).all(
        ...scopeValues(scope),
        query.cursor ?? '',
        ...(query.visibleToPrincipal === undefined ? [] : [query.visibleToPrincipal]),
        states === 'all' ? null : JSON.stringify(states),
        states === 'all' ? null : JSON.stringify(states),
        query.limit + 1,
      );
      const items = rows.slice(0, query.limit).map(goalFromRow);
      return rows.length > query.limit
        ? { items, nextCursor: items[items.length - 1]!.goalId }
        : { items };
    },

    async getGoalSession(scope: GoalStorageScope, goalId: string): Promise<GoalSession | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `SELECT s.* FROM goal_sessions s
        JOIN goals g ON g.goal_id = s.goal_id
        WHERE g.tenant_id = ? AND g.account_id = ? AND g.agent_id = ? AND g.goal_id = ?`,
      ).get(...scopeValues(scope), goalId);
      if (!row) return null;
      return {
        goalSessionId: String(row['goal_session_id']),
        goalId: String(row['goal_id']),
        planVersion: Number(row['plan_version']),
        checkpointVersion: Number(row['checkpoint_version']),
        ...(row['current_round_id'] === null
          ? {}
          : { currentRoundId: String(row['current_round_id']) }),
        pendingEventIds: JSON.parse(String(row['pending_event_ids'])) as string[],
        state: row['state'] as GoalSession['state'],
      };
    },

    async countGoalsByOwner(scope: GoalStorageScope, ownerPrincipalId: string): Promise<number> {
      const db = resolveDb(scope);
      if (!db) return 0;
      const row = prepareCached(
        db,
        `SELECT COUNT(*) AS total FROM goals
        WHERE tenant_id = ? AND account_id = ? AND agent_id = ? AND owner_principal_id = ?`,
      ).get(...scopeValues(scope), ownerPrincipalId);
      return Number(row?.['total'] ?? 0);
    },

    async hasAnyGoal(scope: GoalStorageScope): Promise<boolean> {
      const db = resolveDb(scope);
      if (!db) return false;
      return Boolean(
        prepareCached(
          db,
          'SELECT 1 FROM goals WHERE tenant_id = ? AND account_id = ? AND agent_id = ? LIMIT 1',
        ).get(...scopeValues(scope)),
      );
    },

    async getTask(scope: GoalStorageScope, taskId: string): Promise<Task | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(db, `${TASK_SELECT} AND t.task_id = ?`).get(
        ...scopeValues(scope),
        taskId,
      );
      return row ? taskFromRow(row) : null;
    },

    async listTasks(
      scope: GoalStorageScope,
      goalId: string,
      query: PageQuery,
    ): Promise<Page<Task>> {
      const db = resolveDb(scope);
      if (!db) {
        if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
          throw new RangeError('Task list limit must be between 1 and 100');
        }
        return { items: [] };
      }
      return listTasksQuery(db, scopeValues(scope), { ...query, goalId });
    },

    async listAllTasks(scope: GoalStorageScope, query: ListStoredTasksQuery): Promise<Page<Task>> {
      const db = resolveDb(scope);
      if (!db) {
        if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
          throw new RangeError('Task list limit must be between 1 and 100');
        }
        return { items: [] };
      }
      return listTasksQuery(db, scopeValues(scope), query);
    },

    async listGoalTasksAll(scope: GoalStorageScope, goalId: string): Promise<Task[]> {
      const db = resolveDb(scope);
      if (!db) return [];
      const rows = prepareCached(db, `${TASK_SELECT} AND t.goal_id = ? ORDER BY t.task_id`).all(
        ...scopeValues(scope),
        goalId,
      );
      return rows.map(taskFromRow);
    },

    async listTaskTiming(
      scope: GoalStorageScope,
      query: { state?: Task['state'] | Task['state'][]; limit?: number; cursor?: string },
    ): Promise<Page<TaskTiming>> {
      const limit = query.limit ?? 200;
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 200 ||
        (query.cursor !== undefined && typeof query.cursor !== 'string')
      ) {
        throw new ApplicationError('invalid_request', 'Invalid timing page');
      }
      const db = resolveDb(scope);
      if (!db) return { items: [] };
      const states =
        query.state === undefined ? [] : Array.isArray(query.state) ? query.state : [query.state];
      const rows = prepareCached(
        db,
        `SELECT task_id, goal_id, conversation_id, worker, title, check_at, due_at FROM tasks
          WHERE tenant_id = ? AND account_id = ? AND agent_id = ? AND task_id > ?
          ${states.length ? `AND state IN (${states.map(() => '?').join(',')})` : ''} ORDER BY task_id LIMIT ?`,
      ).all(...scopeValues(scope), query.cursor ?? '', ...states, limit + 1);
      const items = rows.slice(0, limit).map(
        (row): TaskTiming => ({
          taskId: String(row['task_id']),
          goalId: row['goal_id'] === null ? null : String(row['goal_id']),
          conversationId: row['conversation_id'] === null ? null : String(row['conversation_id']),
          worker: row['worker'] as Task['worker'],
          title: String(row['title']),
          checkAt: row['check_at'] === null ? null : String(row['check_at']),
          dueAt: row['due_at'] === null ? null : String(row['due_at']),
        }),
      );
      return { items, ...(rows.length > limit ? { nextCursor: items.at(-1)!.taskId } : {}) };
    },

    async dueGoals(
      scope: GoalStorageScope,
      principalId: string,
      now: string,
      limit: number,
    ): Promise<{ goalId: string; title: string; human: number; agent: number }[]> {
      const db = resolveDb(scope);
      if (!db) return [];
      const firstTime =
        'min(coalesce(julianday(t.check_at), 1e99), coalesce(julianday(t.due_at), 1e99))';
      const rows = prepareCached(
        db,
        `SELECT g.goal_id,g.title,sum(t.worker='human') AS human,sum(t.worker='agent') AS agent
        FROM tasks t JOIN goals g ON g.goal_id=t.goal_id AND g.tenant_id=t.tenant_id AND g.account_id=t.account_id AND g.agent_id=t.agent_id
        WHERE t.tenant_id=? AND t.account_id=? AND t.agent_id=? AND g.owner_principal_id=? AND g.state='active'
        AND t.state IN ('open','in_progress') AND ${firstTime} <= julianday(?)
        GROUP BY g.goal_id ORDER BY min(${firstTime}),g.goal_id LIMIT ?`,
      ).all(...scopeValues(scope), principalId, now, limit);
      return rows.map((row) => ({
        goalId: String(row['goal_id']),
        title: String(row['title']),
        human: Number(row['human']),
        agent: Number(row['agent']),
      }));
    },

    async taskCounts(
      scope: GoalStorageScope,
      principalId: string,
      goalId?: string,
    ): Promise<TaskGroupCount[]> {
      const db = resolveDb(scope);
      if (!db) return [];
      return prepareCached(
        db,
        `SELECT t.worker,t.state,COUNT(*) AS count FROM tasks t
        WHERE t.tenant_id=? AND t.account_id=? AND t.agent_id=? AND ${VISIBLE_TASKS}
        ${goalId === undefined ? '' : 'AND t.goal_id=?'} GROUP BY t.worker,t.state ORDER BY t.worker,t.state`,
      )
        .all(...scopeValues(scope), principalId, ...(goalId === undefined ? [] : [goalId]))
        .map((row) => ({
          worker: row['worker'] as Task['worker'],
          state: row['state'] as Task['state'],
          count: Number(row['count']),
        }));
    },

    async countOpenTasks(
      scope: GoalStorageScope,
      principalId: string,
      worker: Task['worker'],
      owner: TaskOwner,
    ): Promise<{ current: number; total: number | null }> {
      const db = resolveDb(scope);
      if (!db) return { current: 0, total: worker === 'agent' ? null : 0 };
      const column = 'goalId' in owner ? 'goal_id' : 'conversation_id';
      const id = 'goalId' in owner ? owner.goalId : owner.conversationId;
      const common = `FROM tasks t WHERE t.tenant_id=? AND t.account_id=? AND t.agent_id=?
        AND t.worker=? AND t.state NOT IN ('done','closed')`;
      if (worker === 'agent') {
        const row = prepareCached(db, `SELECT COUNT(*) AS current ${common} AND t.${column}=?`).get(
          ...scopeValues(scope),
          worker,
          id,
        )!;
        return { current: Number(row['current']), total: null };
      }
      const row = prepareCached(
        db,
        `SELECT COUNT(*) AS total, COUNT(CASE WHEN t.${column}=? THEN 1 END) AS current
        ${common} AND ${VISIBLE_TASKS}`,
      ).get(id, ...scopeValues(scope), worker, principalId)!;
      return { current: Number(row['current']), total: Number(row['total']) };
    },

    async pendingConfirmations(
      scope: GoalStorageScope,
      principalId: string,
    ): Promise<TaskConfirmationReceipt[]> {
      const db = resolveDb(scope);
      if (!db) return [];
      return prepareCached(
        db,
        `SELECT receipt FROM task_confirmation_responses
        WHERE tenant_id=? AND account_id=? AND agent_id=? AND principal_id=? AND delivered=0 ORDER BY rowid`,
      )
        .all(...scopeValues(scope), principalId)
        .map((r) => JSON.parse(String(r['receipt'])) as TaskConfirmationReceipt);
    },

    async getConfirmationReceipt(
      scope: GoalStorageScope,
      confirmationId: string,
      principalId: string,
    ): Promise<TaskConfirmationReceipt | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `SELECT receipt FROM task_confirmation_responses
        WHERE tenant_id=? AND account_id=? AND agent_id=? AND confirmation_id=? AND principal_id=?`,
      ).get(...scopeValues(scope), confirmationId, principalId);
      return row ? (JSON.parse(String(row['receipt'])) as TaskConfirmationReceipt) : null;
    },

    async getConfirmationById(
      scope: GoalStorageScope,
      confirmationId: string,
    ): Promise<TaskConfirmationReceipt | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `SELECT receipt FROM task_confirmation_responses
        WHERE tenant_id=? AND account_id=? AND agent_id=? AND confirmation_id=?`,
      ).get(...scopeValues(scope), confirmationId);
      return row ? (JSON.parse(String(row['receipt'])) as TaskConfirmationReceipt) : null;
    },

    async listProgress(
      scope: GoalStorageScope,
      subject: GoalProgress['subject'],
      query: PageQuery,
    ): Promise<Page<GoalProgress>> {
      const db = resolveDb(scope);
      if (!db) {
        if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
          throw new RangeError('Progress list limit must be between 1 and 100');
        }
        return { items: [] };
      }
      return progressPage(
        db,
        'progress',
        scope,
        PROGRESS_SUBJECT_WHERE,
        [subject.type, subject.id],
        query,
      );
    },

    async timelineProgress(
      scope: GoalStorageScope,
      subject: GoalProgress['subject'],
      query: PageQuery,
    ): Promise<Page<GoalProgress>> {
      if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
        throw new RangeError('Progress list limit must be between 1 and 100');
      }
      let after: [string, string] | undefined;
      if (query.cursor !== undefined) {
        try {
          const value = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'));
          if (
            !Array.isArray(value) ||
            value.length !== 2 ||
            value.some((v) => typeof v !== 'string')
          ) {
            throw new Error('shape');
          }
          after = [value[0] as string, value[1] as string];
        } catch {
          throw new ApplicationError('invalid_request', 'Invalid progress cursor');
        }
      }
      const db = resolveDb(scope);
      if (!db) return { items: [] };
      const columns =
        'seq, progress_id, tenant_id, account_id, agent_id, owner_id, subject_type, subject_id, ' +
        'operation_id, summary, content, card_json, evidence_refs, actor_type, actor_id, run_id, recorded_at';
      const side = (table: string, legacy: number) =>
        `SELECT * FROM (SELECT ${columns}, ${legacy} AS is_legacy FROM ${table} p
         WHERE ${PROGRESS_SCOPE_WHERE} AND ${PROGRESS_SUBJECT_WHERE}${after ? ' AND (p.recorded_at, p.progress_id) < (?, ?)' : ''}
         ORDER BY p.recorded_at DESC, p.progress_id DESC LIMIT ?)`;
      const values = [
        ...scopeValues(scope),
        subject.type,
        subject.id,
        ...(after ?? []),
        query.limit + 1,
      ];
      const rows = prepareCached(
        db,
        `${side('progress', 0)} UNION ALL ${side('progress_legacy', 1)}
           ORDER BY recorded_at DESC, progress_id DESC LIMIT ?`,
      ).all(...values, ...values, query.limit + 1);
      const items = rows
        .slice(0, query.limit)
        .map((row) => progressFromRow(row, row['is_legacy'] === 1));
      const last = rows[query.limit - 1];
      return rows.length > query.limit && last
        ? {
            items,
            nextCursor: Buffer.from(
              JSON.stringify([String(last['recorded_at']), String(last['progress_id'])]),
            ).toString('base64url'),
          }
        : { items };
    },

    async feedProgress(
      scope: GoalStorageScope,
      ownerId: string,
      query: PageQuery,
    ): Promise<Page<GoalProgress>> {
      const db = resolveDb(scope);
      if (!db) {
        if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
          throw new RangeError('Progress list limit must be between 1 and 100');
        }
        return { items: [] };
      }
      return progressPage(db, 'progress', scope, 'p.owner_id = ?', [ownerId], query, true);
    },

    async countProgressSince(
      scope: GoalStorageScope,
      subject: GoalProgress['subject'],
      since: string,
    ): Promise<number> {
      const db = resolveDb(scope);
      if (!db) return 0;
      const row = prepareCached(
        db,
        `SELECT COUNT(*) AS count FROM progress p WHERE ${PROGRESS_SCOPE_WHERE} AND ${PROGRESS_SUBJECT_WHERE}
           AND p.recorded_at >= ?`,
      ).get(...scopeValues(scope), subject.type, subject.id, since);
      return Number(row?.['count'] ?? 0);
    },

    async getProgressByOperation(
      scope: GoalStorageScope,
      operationId: string,
    ): Promise<GoalProgress | null> {
      const db = resolveDb(scope);
      if (!db) return null;
      const row = prepareCached(
        db,
        `SELECT * FROM progress p WHERE ${PROGRESS_SCOPE_WHERE} AND p.operation_id = ?`,
      ).get(...scopeValues(scope), operationId);
      return row ? progressFromRow(row) : null;
    },
  };
}
