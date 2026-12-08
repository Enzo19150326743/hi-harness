import { z } from 'zod';
import {
  TaskConfirmationInputSchema,
  TaskTimeInputSchema,
  type JsonValue,
  type ToolDefinition,
} from '@hh/contracts';

const text = z.string().min(1).regex(/\S/);
const strings = z.array(text);
const taskTime = TaskTimeInputSchema.nullable()
  .optional()
  .describe(
    '警戒线 / 死线。date 必填；time 省略按 15:00；timezone 省略按宿主时区。传 null 表示清除。',
  );
const goalId = text.describe(
  '必填的目标 ID；本层不从 Session 推断。调用方须提供，且必须符合授权范围。',
);
const revision = z
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)
  .describe('读取时的 revision；冲突后重新读取，勿用旧序号重试。');
const itemNumbers = z.array(z.int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1);
const distinct = (numbers: readonly number[]) => new Set(numbers).size === numbers.length;
const listEdit = z
  .union([
    z.strictObject({ append: strings.min(1).describe('追加这些新条目。') }),
    z.strictObject({
      replace: z
        .array(z.strictObject({ number: itemNumbers.element, text }))
        .min(1)
        .refine((items) => distinct(items.map((item) => item.number)), '序号不能重复')
        .describe('按序号替换条目，number 不得重复。'),
    }),
    z.strictObject({
      remove: itemNumbers
        .refine(distinct, '序号不能重复')
        .meta({ uniqueItems: true })
        .describe('删除这些序号的条目，无需重发原文。所有序号均指修改前的列表。'),
    }),
  ])
  .describe('append、replace、remove 三选一。序号从 1 开始，基于读取时的列表。');
const pagination = {
  limit: z.int().min(1).max(100).default(20).describe('本页最多返回条数。'),
  cursor: text.optional().describe('上次返回的 nextCursor；继续读取时保持原筛选条件。'),
};
const taskId = text.describe('任务 ID；不是 Goal ID 或会话 ID。');
const dependsOnHint = '前置任务 ID，须属于同一目标且不能成环。前置任务未 done 时本任务不可执行。';
const dependsOn = strings.meta({ uniqueItems: true });
const goalStates = z.enum(['active', 'paused', 'achieved', 'cancelled']);
const nonEmpty = (patch: object) => Object.keys(patch).length > 0;

/** 工具入参的唯一定义：invoke 用它校验并补默认值，对外 JSON Schema 也由它生成。 */
export const goalToolInputs = {
  goals_create: z.strictObject({
    title: text.describe('目标名称。'),
    description: text.describe(
      'Write short, clear sentences that make sense without the chat history. State the Goal’s purpose and scope. Name known people, departments, and projects, and say who is responsible for what. For an ongoing role, add the current holder in parentheses if known. Make clear which events belong to this Goal.',
    ),
    kind: z.enum(['outcome', 'ongoing']).describe('outcome 有终点；ongoing 持续关注。'),
    rules: strings
      .optional()
      .describe(
        '用户约束、行动边界与反馈约定；Agent 当前工作判断须明确标注，不冒充用户授权。缺省为空。',
      ),
    doneWhen: strings
      .optional()
      .describe('何时算完成，缺省为空；不是待办清单，不强行为 ongoing 编造终点。'),
    domain: z.string().nullable().optional().describe('可选领域，缺省为空。'),
    homeConversationId: text.describe('必填的默认汇报主聊 ID；外层绑定后传入，本层不推断。'),
  }),
  goals_list: z.strictObject({
    ...pagination,
    filter: z
      .strictObject({
        states: z
          .union([z.literal('all'), z.array(goalStates).min(1)])
          .default(['active'])
          .describe('省略时只列 active；all 包含暂停和终态。'),
      })
      .default({ states: ['active'] }),
  }),
  goals_get: z.strictObject({ goalId }),
  goals_advance: z.strictObject({
    goalId,
    instruction: text.max(32_000).describe('本次交给目标会话执行的明确任务和必要背景。'),
    wake: z
      .enum(['now', 'next'])
      .describe(
        'now：立即唤醒目标会话执行这项任务；next：只同步主聊已经处理的事实，不唤醒，目标会话下一次调用模型时一并带上。',
      ),
  }),
  goals_notify: z.strictObject({
    summary: text
      .max(32_000)
      .describe(
        '交给主聊的有用增量：说明与用户工作的具体关系、实质变化及需要主聊做什么。先核对同一事项最近交付内容和时间，遵守普通通知预算；无关、无增量或可合并的连续更新不逐条发送。文件成果保留名称和完整绝对路径，不发送内部推理。',
      ),
    wake: z
      .enum(['now', 'next'])
      .describe(
        'now：需要主聊本次处理时使用，包括命中逐条提醒约定、约定汇总已到点、用户等待结果或风险影响当前工作。若没有约定稍后汇总，新情况可能改变用户接下来的安排，即使没有硬截止，也优先用 now 交主聊判断。next：仅供主聊下次处理时参考；主聊空闲时不会启动执行，也不会定时唤醒。主聊已运行时按既有追加机制处理。',
      ),
  }),
  goals_edit: z.strictObject({
    goalId,
    expectedRevision: revision,
    patch: z
      .strictObject({
        title: text.optional(),
        description: text.optional(),
        domain: z.string().nullable().optional().describe('null 清空领域。'),
        rules: listEdit.optional(),
        doneWhen: listEdit.optional(),
        state: goalStates
          .optional()
          .describe(
            '仅在用户明确要求暂停、恢复或取消，或已有完成依据时设置。paused 可改回 active；achieved、cancelled 不可再改。标记 achieved 前先用 goals_publish_progress 汇报依据。',
          ),
      })
      .refine(nonEmpty, 'patch 不能为空')
      .meta({ minProperties: 1 }),
  }),
  goals_publish_progress: z.strictObject({
    goalId,
    summary: text
      .max(200)
      .describe(
        '标题，20 字以内，必须带主语：「哪件事 + 到了什么状态」，读者不看正文也知道是什么事的什么进展，如“文档历史版本：灰度完成，下周全量”“待办交接方案：定为交给对应 Goal 会话”。不写没有主语的“下一步重点是…”“进展顺利”，不写“处理了 N 条消息”这类工作量。',
      ),
    content: text
      .max(4000)
      .describe(
        '支撑结论的要点，最多 3 条、150 字以内，信息密度优先，能少写就少写；要点不复述 summary，不写“尚无证据”“不等于落地”“建议确认后创建”这类保留话和流程话术，不重复已发布汇报里的内容；每条对应一个目标或任务，写清价值或影响，并给出支撑判断的依据或洞察，需要用户决定或行动的放最后一条。按 Markdown 渲染：每条要点用“- ”开头单独一行，单个换行不会分段，要分段请空一行。不按时间罗列过程，不写工具、事件来源，不复述上一次汇报。',
      ),
    evidenceRefs: z
      .array(text.max(2000))
      .max(30)
      .optional()
      .describe(
        'Cite the original user-visible message IDs, source URLs, or file paths that support the conclusion. For a correction cite the message that supplied it; a reply restating the conclusion is not its source. Do not invent IDs.',
      ),
    dedupeEvidence: z
      .array(z.string().trim().min(1).max(512))
      .min(2)
      .max(4)
      .refine((ids) => new Set(ids).size === ids.length, '证据标识必须各不相同')
      .optional()
      .describe(
        '仅用于当前运行的目标内的记忆洞察。从本轮同一次 memory_search_local 的结果中原样选出 2–4 个：返回了 sourceKey 时必须带上它，其余为支撑结论的候选 memoryId；publishable 为 false 的候选不能使用。宿主只接受本轮发给本目标的标识，生成记忆在发布时仍须是查询时的版本，否则返回 evidence_not_issued。同一组标识重复命中只记录一次，顺序无关。另用 evidenceRefs 提供可核对的来源。不要设置 force。',
      ),
    card: z
      .strictObject({
        title: text.max(200),
        metrics: z
          .array(
            z.strictObject({
              label: text.max(200),
              value: text.max(100),
              target: text.max(200),
              note: text.max(300),
            }),
          )
          .min(1)
          .max(4),
      })
      .optional()
      .describe(
        '仅在有可核对的指标和目标值时提供；单位与口径和来源一致，不推算无依据的数值。普通文字结果不提供。',
      ),
    force: z
      .boolean()
      .optional()
      .describe(
        '默认不传。仅在本窗口配额已用完、又出现真正重大的问题时设为 true，例如线上事故、严重影响目标的阻塞或必须纠正的错误结论；普通进展、风险提示和补充说明一律不用。',
      ),
  }),
  goals_list_progress: z.strictObject({
    goalId,
    ...pagination,
  }),
  tasks_create: z
    .strictObject({
      worker: z
        .enum(['human', 'agent'])
        .describe(
          '必填。human：不可替代或用户明确保留的具体动作，说明需要本人做什么并提供可处理材料。agent：目标与授权内可代办的跨轮交付，应自主推进；业务归用户、被 @、工作复杂或工具暂不可用不使整项成为 human。Agent 工作中的方向、方案、授权与验收节点用原 agent Task 的 confirmation，不另建 human Task；需要用户知情不等于需要用户行动。',
        ),
      title: text.describe('任务的具体动作与对象，不写当前进度。'),
      description: text.describe(
        '任务定义、范围、预期交付及当前有效业务节点；保留必要来源和 Markdown 操作入口，可更新合批范围与每单办理事实，不追加执行流水或汇报历史。',
      ),
      doneWhen: strings
        .optional()
        .describe(
          '可核实的任务验收条件，不写当前进度；人类事项的提醒、已读或周期结束不代表完成；可以为空。',
        ),
      dependsOn: dependsOn
        .optional()
        .describe(`${dependsOnHint}只有归属目标的任务可以有前置任务。`),
      checkAt: taskTime.describe(
        '警戒或复核时机；无明确截止也安排保守的未来暂定复核，不冒充完成承诺。到点宿主投给归属会话核实，不自动执行业务。',
      ),
      dueAt: taskTime.describe(
        '硬截止：仅填写来源或用户已明确的最晚完成时间；未明确用 null，不以默认复核日期冒充截止。',
      ),
    })
    .describe('创建 worker=human 的 Task 前，确认用户明确同意把该事项加入待办。'),
  tasks_get: z.strictObject({ taskId }),
  tasks_list: z.strictObject({
    scope: z
      .enum(['current', 'all'])
      .default('current')
      .describe('current：只列当前目标或当前会话的任务；all：列出当前主体的全部任务，跨归属只读。'),
    worker: z.enum(['human', 'agent']).optional().describe('只列由该方驱动的任务。'),
    state: z
      .enum(['open', 'in_progress', 'awaiting_confirmation', 'done', 'closed'])
      .optional()
      .describe('只列该状态的任务。'),
    ...pagination,
  }),
  tasks_edit: z
    .strictObject({
      taskId,
      expectedRevision: revision,
      patch: z
        .strictObject({
          worker: z
            .enum(['human', 'agent'])
            .optional()
            .describe(
              '按实际推进责任调整；human 仅限不可替代或用户明确保留的具体动作，不将整个调查或交付因业务归用户就转给人，必要确认节点使用原 agent Task.confirmation 显式呈现。',
            ),
          title: text.optional().describe('任务的具体动作与对象，不写当前进度。'),
          description: text
            .optional()
            .describe(
              '维护定义、当前有效业务节点、相容批次范围、每单办理事实与必要 Markdown 入口，不追加执行流水或汇报历史。',
            ),
          doneWhen: listEdit.optional().describe('修改可核实的验收条件，不用于记录进度。'),
          dependsOn: dependsOn.optional().describe(`整体替换前置任务列表。${dependsOnHint}`),
          checkAt: taskTime,
          dueAt: taskTime,
          confirmation: TaskConfirmationInputSchema.optional().describe(
            '在原 agent Task 提交确认材料并进入待确认；不新建 human Task。回答由用户界面提交后自动接续，模型不可代答或自行解除待确认。',
          ),
          state: z
            .enum(['open', 'in_progress', 'awaiting_confirmation', 'done', 'closed'])
            .optional()
            .describe(
              'done 表示该 Task 已完成。仅当 Task 的 worker=human 时，标记 done 前须取得用户对该事项的明确完成确认。仅在误标完成时重新打开。',
            ),
        })
        .refine(nonEmpty, 'patch 不能为空')
        .meta({ minProperties: 1 }),
    })
    .describe(
      '将 worker 从 agent 改为 human，或变更现有 worker=human 的 Task 的状态、负责人或核心要求前，确认用户明确同意。只整理 description 的措辞、结构或排版且保留原意时，可直接编辑。',
    ),
  tasks_delete: z
    .strictObject({ taskId, expectedRevision: revision })
    .describe('删除本人负责的任务须先取得用户对删除该任务的明确同意。'),
} as const;

export type GoalToolName = keyof typeof goalToolInputs;
export type GoalToolInput<Name extends GoalToolName> = z.output<(typeof goalToolInputs)[Name]>;

const goalConversationIds =
  '返回的 homeConversationId、goalSessionId 是 hi harness 业务会话标识，不是 原生执行器的 sessionKey；不得传给 sessions_history 或 sessions_send。原生会话键只取自原生会话发现工具或可信原生运行时。hi harness 跨会话协作使用 goals_advance / goals_notify。';

const descriptions: Record<GoalToolName, string> = {
  goals_create:
    '创建前查看已有 Goal、读取相关 Skill；同职责的 Goal 优先复用。用户明确委托持续跟进可定位的项目或事项，或委托需要跨轮推进的有限交付时，形成有限职责后调用；自然托付不需再确认是否创建或填写完整流程。只有实质影响方向、权限或承诺的缺口才问；探索点子、展示或预选不等于委托。创建即 active，不自动执行；有当前工作时由主聊 goals_advance 交接推进，后续补充用 goals_edit。创建后根据 defaultSchedules 回执简要告知用户已安排的维护时段和时区；默认巡检和复盘保持维护职责，业务检查复用同用途业务计划或另建，并对齐实际规则。' +
    goalConversationIds,
  goals_list:
    '分页读取目标概览。默认只列仍在关注的目标；nextCursor 存在表示未读完。' + goalConversationIds,
  goals_get:
    '读取完整目标定义及 revision。rules 和 doneWhen 按返回顺序从 1 编号。' + goalConversationIds,
  goals_advance:
    '主聊把归属某个目标的事交给目标会话：活动 loop 接收追加；空闲时 wake=now 入队执行，wake=next 只保存已处理事实。不等待执行完成，原生接纳不代表模型已消费。',
  goals_notify:
    '将当前 Goal 与用户有关的有用结果或待决事项交付主聊，来源和目的地由宿主绑定；告警、恢复消息或已记 Progress 不自动满足通知条件。summary 只交代新增、更正或待决事项，完整汇总按用户要求。wake 只控制主聊调度，不命令主聊 request_output；主聊独立判断是否告知用户。成功回执仅表示已交付或排队，不等于已处理、已读或答复。',
  goals_edit: `只修改 patch 中提供的字段；不记录进展。数组每次只做一种操作。${goalConversationIds}`,
  goals_publish_progress:
    '给用户的简短汇报，进入「动态」，会占用用户的注意力。增量原则：调用前先看已经真正发布给用户的汇报（上下文中的最近进展，不够时用 goals_list_progress 中不带 legacy 的条目；legacy 旧记录用户从未看到，不算已汇报），只写相对上次发布的新变化，已发布过的结论、要点不再重复；没有新增就不调用。调用前先自问：围绕当前目标和未完成任务，这段时间是否真的发生了对用户有价值、值得占用其注意力的事？答不出具体价值就不调用，不为凑汇报或证明自己在工作而发。每个目标每 3 小时（北京时间固定窗口）最多 2 次，通常 1 次或不发；本窗口没有与目标实际相关的进展时不调用，与目标无关的事件不算工作量。高信息密度，按金字塔原则、结论先行：summary 是结论，content 只放支撑结论的新事实、判断与需要用户做的事，每个字都要有信息量；先给结论，再给支撑，围绕目标和任务说明这段工作对用户的价值——推进到哪、解决了什么、风险是什么、需要用户做什么。要给真知灼见：站在整个目标的高度，把分散的事件串起来，指出用户自己逐条看消息不容易看出的判断，如趋势、关联、矛盾、被忽视的风险或机会，以及它对目标走向的影响；不是事实的转述或流水账。不会通知主聊；需要立刻告诉用户的事另用 goals_notify。返回值附带本窗口剩余可汇报次数，超出时拒绝且不写入；只有真正重大的问题才用 force 突破配额。工作过程、等待条件和中间结论写工作笔记，不写这里。已发布的汇报不能修改或删除。',
  goals_list_progress:
    '按时间倒序分页查看目标历史进展；legacy 为 true 的是迁移前的旧记录，只读。nextCursor 存在表示未读完。',
  tasks_create:
    '创建轻量待办，初始 open；不创建 Session、不自动执行。沿用已授权范围与明确责任，超范围、责任不清或新增用户承诺先对齐；用户请求创建须反馈实际结果、分工和时间。按实体参考核对 worker、去重批次及暂定复核；归属由宿主绑定。checkAt/dueAt 到点投给归属会话，不自动完成、延期或建下一周期；周期节奏用 Schedule。',
  tasks_get: '读取任务详情和 revision。',
  tasks_list:
    '分页列出待办，含 done。默认只列当前目标或当前会话；scope=all 列全部，跨归属只读。排序为未完成优先、人类驱动优先、新建优先。open 且 blockedBy 为空表示无未完成前置任务；human 不构成替用户完成关键动作的授权。不包含执行流水。',
  tasks_edit:
    '修改内容、实际推进责任、依赖、时间或状态；只能改当前归属的任务。真实增量维护对应字段，实际完成才 done，Task 完成不自动完成 Goal。时间变化可重新触发提醒；复核未完成时合理更新 checkAt，不擅改硬 dueAt，也不把旧项覆盖成下一周期。',
  tasks_delete: '删除不再需要的任务，同时从其他任务的前置任务中移除它。',
};

export const goalToolDefinitions: readonly ToolDefinition[] = Object.entries(goalToolInputs).map(
  ([name, schema]) => {
    const { $schema: _schema, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' });
    return {
      name,
      description: descriptions[name as GoalToolName],
      inputSchema: inputSchema as JsonValue,
    };
  },
);
