import {
  creationEffects,
  changeWarnings,
  createGoalTaskService,
  type GoalTaskService,
} from '@hi-harness/goals';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  ApplicationError,
  type Goal,
  type JsonValue,
  type RequestContext,
  type Task,
  type TaskOwner,
} from '@hi-harness/contracts';
import type { ToolInvocation, ToolResult, ToolService, GoalToolServiceOptions } from './api.js';
import type { GoalToolStorage } from './ports.js';
import {
  goalToolDefinitions,
  goalToolInputs,
  type GoalToolInput,
  type GoalToolName,
} from './goal-definitions.js';

/** 存储的非成功状态原样作为工具错误，例如 not_found、conflict、invalid_transition。 */
type Outcome = { ok: true; output: unknown } | { ok: false; error: string; message?: string };
const ok = (output: unknown): Outcome => ({ ok: true, output });
const fail = (error: string, message?: string): Outcome => ({
  ok: false,
  error,
  ...(message === undefined ? {} : { message }),
});

const humanTaskConsentNote =
  'This change was saved. Verify that the user explicitly agreed to this specific change to their task. An unambiguous statement in chat counts. If consent was missing, restore the prior state where possible without overwriting later changes; tell the user about anything that could not be restored.';

const humanTaskDescriptionNote =
  'The description was saved. Wording, structure, and formatting edits that preserve meaning need no user confirmation. If this edit changed the task requirements, verify the user explicitly agreed. If consent was missing, restore the prior description without overwriting later changes; tell the user about anything that could not be restored.';

function goalEditReceipt(before: Goal, after: Goal) {
  const fields = ['title', 'description', 'domain', 'rules', 'doneWhen', 'state'] as const;
  const changedFields = fields.filter((field) => !isDeepStrictEqual(before[field], after[field]));
  return {
    goalId: after.goalId,
    revision: after.revision,
    changedFields,
    ...(changedFields.includes('rules') && { rules: after.rules }),
    ...(changedFields.includes('doneWhen') && { doneWhen: after.doneWhen }),
    ...(changedFields.includes('state') && { state: after.state }),
  };
}

function taskEditReceipt(before: Task, after: Task, owner: TaskOwner) {
  const fields = [
    'title',
    'description',
    'worker',
    'state',
    'checkAt',
    'dueAt',
    'doneWhen',
    'dependsOn',
    'blockedBy',
    'confirmation',
  ] as const;
  const changedFields = fields.filter((field) => !isDeepStrictEqual(before[field], after[field]));
  const effectiveValues = Object.fromEntries(
    changedFields
      .filter(
        (field) =>
          field !== 'title' &&
          field !== 'description' &&
          field !== 'dependsOn' &&
          field !== 'confirmation',
      )
      .map((field) => [field, after[field]]),
  );
  return {
    taskId: after.taskId,
    ...owner,
    revision: after.revision,
    changedFields,
    ...effectiveValues,
    ...(changedFields.includes('confirmation') && {
      confirmation: after.confirmation
        ? {
            confirmationId: after.confirmation.confirmationId,
            createdAt: after.confirmation.createdAt,
          }
        : null,
    }),
  };
}

/** Follow-on registration cannot turn a committed mutation into an instruction to retry it. */
async function afterChange<T extends object>(
  output: T,
  notify: ((context: RequestContext, id: string) => Promise<void>) | undefined,
  context: RequestContext,
  id: string,
  warnings?: readonly string[],
): Promise<Outcome> {
  const combined = await changeWarnings(notify, context, id, warnings);
  return ok(combined.length ? { ...output, warnings: combined } : output);
}

/** 每个目标每 3 小时（北京时间对齐的固定窗口）最多发布 2 次汇报。 */
const publishLimit = 2;
const windowMs = 3 * 60 * 60 * 1000;
const beijingOffsetMs = 8 * 60 * 60 * 1000;
function publishWindow(now: Date) {
  const startMs =
    Math.floor((now.getTime() + beijingOffsetMs) / windowMs) * windowMs - beijingOffsetMs;
  return { start: new Date(startMs).toISOString(), startMs, endMs: startMs + windowMs };
}
function quotaHint(window: ReturnType<typeof publishWindow>, now: Date, used: number) {
  const clock = (ms: number) => new Date(ms + beijingOffsetMs).toISOString().slice(11, 16);
  const elapsed = Math.floor(((now.getTime() - window.startMs) / windowMs) * 100);
  const remaining = Math.max(0, publishLimit - used);
  const range = `当前窗口 ${clock(window.startMs)}–${clock(window.endMs)}（北京时间，已过 ${elapsed}%）`;
  return remaining
    ? `${range}，本窗口最多还可汇报 ${remaining} 次。`
    : `${range}，本窗口不可再汇报；新结论留在工作笔记，下个窗口 ${clock(window.endMs)} 开始。`;
}

/**
 * Goal / Task / 进展工具的执行入口。身份与 scope 只取自可信 context，不取自模型参数；
 * 入参按 goalToolInputs 校验并补默认值。不处理 Session 绑定与 goalId 补齐，那是外层桥接的职责。
 */
export function createGoalToolService(
  storage: GoalToolStorage,
  options: GoalToolServiceOptions = {},
  operations = createGoalTaskService(storage),
): ToolService {
  const definitions = goalToolDefinitions.filter(
    (tool) =>
      (!options.names || options.names.includes(tool.name as GoalToolName)) &&
      (tool.name !== 'goals_advance' || options.advance) &&
      (tool.name !== 'goals_notify' || options.notify),
  );
  const allowed = new Set(definitions.map((tool) => tool.name));
  const authorize = (context: RequestContext) => {
    if (
      !context.scope.tenantId ||
      !context.scope.accountId ||
      !context.scope.agentId ||
      !context.principalId
    )
      throw new Error('goal_scope_forbidden');
  };
  return {
    async list(context) {
      authorize(context);
      return options.enabled?.() === false ? [] : definitions;
    },
    async invoke(context, invocation) {
      authorize(context);
      const result = (output: JsonValue, isError: boolean): ToolResult => ({
        callId: invocation.callId,
        isError,
        output,
      });
      if (options.enabled?.() === false || !allowed.has(invocation.name))
        return result({ error: 'unknown_tool' }, true);
      const name = invocation.name as GoalToolName;
      const parsed = goalToolInputs[name].safeParse(invocation.input);
      if (!parsed.success)
        return result(
          {
            error: 'invalid_input',
            issues: parsed.error.issues.map(({ path, message }) => ({
              path: path.map(String),
              message,
            })),
          },
          true,
        );
      let outcome: Outcome;
      try {
        outcome = await run(operations, storage, options, context, invocation, name, parsed.data);
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        return result({ error: error.code, message: error.message }, true);
      }
      // 存储返回的记录都是可 JSON 序列化的普通对象。
      return outcome.ok
        ? result(outcome.output as JsonValue, false)
        : result(
            {
              error: outcome.error,
              ...(outcome.message === undefined ? {} : { message: outcome.message }),
            },
            true,
          );
    },
  };
}

async function run(
  operations: GoalTaskService,
  storage: GoalToolStorage,
  options: GoalToolServiceOptions,
  context: RequestContext,
  invocation: ToolInvocation,
  name: GoalToolName,
  data: unknown,
): Promise<Outcome> {
  if (name === 'goals_advance' || name === 'goals_notify') {
    if (!invocation.origin) return fail('managed_run_required');
    const call = { origin: invocation.origin, callId: invocation.callId };
    return ok(
      name === 'goals_advance'
        ? await options.advance!(context, data as GoalToolInput<'goals_advance'>, call)
        : await options.notify!(context, data as GoalToolInput<'goals_notify'>, call),
    );
  }
  const scope = context.scope;
  const taskOwner = async (): Promise<TaskOwner | null> =>
    invocation.taskOwner ??
    (invocation.origin && options.taskOwner
      ? await options.taskOwner(context, invocation.origin)
      : null);
  switch (name) {
    case 'goals_create': {
      const input = data as GoalToolInput<'goals_create'>;
      const definition = withoutUndefined(input);
      const { goal: created, goalCount } = invocation.origin
        ? await operations.createGoalWithCount(context, definition)
        : { goal: await operations.createGoal(context, definition), goalCount: undefined };
      const effects = await creationEffects(options, context, created.goalId);
      return ok({
        ...(goalCount === undefined
          ? created
          : {
              message: `Goal created successfully. Total Goals for this Agent: ${goalCount}.`,
              title: created.title,
              goalId: created.goalId,
              goalSessionId: created.goalSessionId,
              goalCount,
              revision: created.revision,
              note: 'If you skipped reviewing existing Goals or reading the relevant Skill before creation, do so now. If Goals duplicate each other, report the overlap and proposed merge to the user. Merge only after the user approves, and preserve outstanding work. State known requirements explicitly in the Goal description. Use verified names and identifiers when needed for routing.',
            }),
        ...effects,
      });
    }
    case 'goals_list': {
      const { filter, ...page } = data as GoalToolInput<'goals_list'>;
      return ok(await operations.listGoals(context, { ...withoutUndefined(page), filter }));
    }
    case 'goals_get': {
      const goal = await operations.getGoal(context, (data as GoalToolInput<'goals_get'>).goalId);
      return goal ? ok(goal) : fail('not_found');
    }
    case 'goals_edit': {
      const { patch, ...input } = data as GoalToolInput<'goals_edit'>;
      const edited = await operations.updateGoal(context, {
        ...input,
        patch: withoutUndefined(patch),
      });
      if (edited.status !== 'updated') return fail(edited.status);
      const receipt = invocation.origin ? goalEditReceipt(edited.before, edited.goal) : edited.goal;
      return afterChange(receipt, options.onGoalChanged, context, edited.goal.goalId);
    }
    case 'goals_publish_progress': {
      const { goalId, force, dedupeEvidence, ...input } =
        data as GoalToolInput<'goals_publish_progress'>;
      const goal = await operations.getGoal(context, goalId);
      if (!goal) return fail('not_found');
      const subject = { type: 'goal', id: goalId } as const;
      let operationId = `${invocation.runId}:${invocation.callId}`;
      if (dedupeEvidence) {
        if (!invocation.origin || !options.taskOwner) return fail('managed_run_required');
        const owner = await options.taskOwner(context, invocation.origin);
        if (!('goalId' in owner) || owner.goalId !== goalId) return fail('not_found');
        if (goal.state !== 'active') return fail('invalid_transition');
        if (force || !input.evidenceRefs?.length) return fail('invalid_input');
        // Keys from one search in this run, at their recalled revisions, share a fingerprint.
        if (!(await options.issuedEvidence?.(context, goalId, invocation.runId, dedupeEvidence)))
          return fail('evidence_not_issued');
        const digest = createHash('sha256')
          .update(JSON.stringify([goalId, [...dedupeEvidence].sort()]))
          .digest('hex');
        operationId = `memory-insight:${digest}`;
      }
      const now = new Date();
      const window = publishWindow(now);
      // 配额检查与写入在存储内同一事务完成；force 只放开上限，仍按窗口计数。
      const published = await storage.goalProgress.append(
        scope,
        {
          ...withoutUndefined(input),
          subject,
          operationId,
          actor: { type: 'agent', id: context.principalId },
          runId: invocation.runId,
        },
        { since: window.start, limit: force ? Infinity : publishLimit },
      );
      if (published.status === 'not_found') return fail('not_found');
      if (published.status === 'quota_exceeded')
        return fail('publish_quota_exceeded', quotaHint(window, now, published.used));
      return ok({ ...published, quota: quotaHint(window, now, published.used) });
    }
    case 'goals_list_progress': {
      const { goalId, ...page } = data as GoalToolInput<'goals_list_progress'>;
      if (!(await operations.getGoal(context, goalId))) return fail('not_found');
      const query = withoutUndefined(page);
      const subject = { type: 'goal' as const, id: goalId };
      // 迁移前的旧进展只读保留在目标时间线，不进入动态或上下文。
      return ok(await storage.goalProgress.timeline(scope, subject, query));
    }
    case 'tasks_create': {
      const owner = await taskOwner();
      if (!owner) return fail('task_owner_required');
      const input = data as GoalToolInput<'tasks_create'>;
      const created = await operations.createTask(context, { ...withoutUndefined(input), owner });
      if (created.status !== 'created') return fail(created.status);
      const task = created.task;
      const receipt = invocation.origin
        ? {
            taskId: task.taskId,
            title: task.title,
            ...owner,
            revision: task.revision,
            ...(task.checkAt && { checkAt: task.checkAt }),
            ...(task.dueAt && { dueAt: task.dueAt }),
            ...(task.blockedBy.length > 0 && { blockedBy: task.blockedBy }),
          }
        : task;
      const summary = await operations.taskSummary(context, task, owner, true);
      return afterChange(
        {
          ...receipt,
          ...summary,
          ...(task.worker === 'human' && !invocation.userTaskAction
            ? { note: humanTaskConsentNote }
            : {}),
        },
        options.onTaskChanged,
        context,
        task.taskId,
        summary.warnings,
      );
    }
    case 'tasks_get': {
      const task = await operations.getTask(context, (data as GoalToolInput<'tasks_get'>).taskId);
      return task ? ok(task) : fail('not_found');
    }
    case 'tasks_list': {
      const { scope: range, ...page } = data as GoalToolInput<'tasks_list'>;
      const owner = range === 'current' ? await taskOwner() : null;
      if (range === 'current' && !owner) return fail('task_owner_required');
      const result = await operations.listTasks(context, withoutUndefined(page), owner);
      return result ? ok(result) : fail('not_found');
    }
    case 'tasks_edit':
    case 'tasks_delete': {
      const input = data as GoalToolInput<'tasks_edit'> | GoalToolInput<'tasks_delete'>;
      const owner = await taskOwner();
      if (name === 'tasks_delete') {
        const deleted = await operations.deleteTask(context, input, owner);
        if (deleted.status !== 'deleted') return fail(deleted.status);
        const task = deleted.before;
        return afterChange(
          {
            status: 'deleted',
            taskId: task.taskId,
            goalId: task.goalId,
            ...(task.worker === 'human' && !invocation.userTaskAction
              ? { note: humanTaskConsentNote }
              : {}),
          },
          options.onTaskChanged,
          context,
          task.taskId,
        );
      }
      const { patch: changes, ...rest } = input as GoalToolInput<'tasks_edit'>;
      const descriptionOnly =
        changes.description !== undefined && Object.keys(withoutUndefined(changes)).length === 1;
      const edited = await operations.updateTask(
        context,
        { ...rest, patch: withoutUndefined(changes) },
        owner,
      );
      if (edited.status !== 'updated') return fail(edited.status);
      const task = edited.before;
      const consentReminder =
        (task.worker === 'human' || changes.worker === 'human') && !invocation.userTaskAction
          ? { note: humanTaskConsentNote }
          : {};
      const summary = await operations.taskSummary(context, edited.task, owner!, false);
      return afterChange(
        {
          ...(invocation.origin ? taskEditReceipt(task, edited.task, owner!) : edited.task),
          ...(descriptionOnly && consentReminder.note
            ? { note: humanTaskDescriptionNote }
            : consentReminder),
          ...summary,
        },
        options.onTaskChanged &&
          ((ctx, id) =>
            options.onTaskChanged!(
              ctx,
              id,
              invocation.origin
                ? { before: edited.before, task: edited.task, origin: invocation.origin }
                : undefined,
            )),
        context,
        edited.task.taskId,
        summary.warnings,
      );
    }
  }
}

/** Zod 输出含 undefined 的可选键；存储类型开启 exactOptionalPropertyTypes，需去掉这些键。 */
function withoutUndefined<T extends object>(
  value: T,
): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}
