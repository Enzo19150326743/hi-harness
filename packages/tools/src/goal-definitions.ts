import { z } from 'zod';
import {
  goalTitleLimit,
  TaskConfirmationInputSchema,
  TaskTimeInputSchema,
  type JsonValue,
  type ToolDefinition,
} from '@hi-harness/contracts';

const text = z.string().min(1).regex(/\S/);
const strings = z.array(text);
const taskTime = TaskTimeInputSchema.nullable()
  .optional()
  .describe(
    'Checkpoint or hard deadline. date is required; time defaults to 15:00; timezone defaults to the host time zone. Pass null to clear.',
  );
const goalId = text.describe(
  '必填的目标 ID；本层不从 Session 推断。调用方须提供，且必须符合授权范围。',
);
const revision = z
  .int()
  .min(1)
  .max(Number.MAX_SAFE_INTEGER)
  .describe(
    'Revision observed when reading; reread on conflict instead of retrying a stale value.',
  );
const itemNumbers = z.array(z.int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1);
const distinct = (numbers: readonly number[]) => new Set(numbers).size === numbers.length;
const listEdit = z
  .union([
    z.strictObject({ append: strings.min(1).describe('Append these new items.') }),
    z.strictObject({
      replace: z
        .array(z.strictObject({ number: itemNumbers.element, text }))
        .min(1)
        .refine(
          (items) => distinct(items.map((item) => item.number)),
          'item numbers must be unique',
        )
        .describe('Replace items by 1-based number; numbers must not repeat.'),
    }),
    z.strictObject({
      remove: itemNumbers
        .refine(distinct, 'item numbers must be unique')
        .meta({ uniqueItems: true })
        .describe(
          'Remove items by 1-based number relative to the list before this edit, without resending their text.',
        ),
    }),
  ])
  .describe('Choose one of append, replace, or remove. Numbers are 1-based from the read list.');
const pagination = {
  limit: z
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe('Maximum number of items to return per page.'),
  cursor: text
    .optional()
    .describe('nextCursor from the previous page; keep the same filters when paging.'),
};
const taskId = text.describe('Task ID (not a Goal ID or conversation ID).');
const dependsOnHint =
  'Prerequisite task IDs in the same Goal; must not form a cycle. This task cannot run while prerequisites are not done.';
const dependsOn = strings.meta({ uniqueItems: true });
const goalStates = z.enum(['active', 'paused', 'achieved', 'cancelled']);
const nonEmpty = (patch: object) => Object.keys(patch).length > 0;
const progressAttachmentInput = z.union([
  z.strictObject({
    artifactId: text.describe('当前可信来源会话中已注册的产物 ID。'),
  }),
  z.strictObject({
    path: text.max(2000).describe('当前可信工作区内的精确文件路径（绝对路径或相对工作区路径）。'),
    title: text.max(200).optional().describe('可选展示名称，默认使用文件名。'),
  }),
]);

const progressCoverInput = z.union([
  z.strictObject({
    artifactId: text.describe('当前可信来源会话中已注册的本地图片产物 ID。'),
    alt: text.max(200).optional().describe('图片替代文本。'),
  }),
  z.strictObject({
    path: text.max(2000).describe('当前可信工作区内的精确本地图片路径（PNG/JPEG/GIF/WebP）。'),
    alt: text.max(200).optional().describe('图片替代文本。'),
  }),
]);

/** 工具入参的唯一定义：invoke 用它校验并补默认值，对外 JSON Schema 也由它生成。 */
export const goalToolInputs = {
  goals_create: z.strictObject({
    title: text.max(goalTitleLimit).describe('目标名称。'),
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
        title: text.max(goalTitleLimit).optional(),
        description: text.optional(),
        domain: z.string().nullable().optional().describe('null 清空领域。'),
        rules: listEdit.optional(),
        doneWhen: listEdit.optional(),
        state: goalStates
          .optional()
          .describe(
            '仅在用户明确要求暂停、恢复或取消，或已有完成依据时设置。paused 可改回 active；achieved、cancelled 不可再改。标记 achieved 前先核实目标验收条件及全部未结束任务，仍有待办、进行中或待确认事项时保持跟进。最后一次任务或目标变更后，用 goals_publish_progress 发布 kind=update 的完成依据，再单独设置 achieved。',
          ),
      })
      .refine(nonEmpty, 'patch 不能为空')
      .meta({ minProperties: 1 }),
  }),
  goals_publish_progress: z.strictObject({
    goalId,
    kind: z
      .enum(['update', 'risk', 'insight'])
      .optional()
      .describe(
        '进展分类，每次决定发布后须主动显式传入（仅兼容旧调用可省略并默认 update）。按读者核心收获选择：update（阶段成果、交付或阻塞解除）、insight（深度洞察、新发现或精选，须说明来源与入选理由）、risk（已阻塞或具体风险，须写明受影响目标和后果）；勿为换图标而改变分类。',
      ),
    emoji: z
      .string()
      .max(32)
      .optional()
      .describe(
        '标题前视觉锚点，每次决定发布后须主动显式传入一个贴合具体主题的单个原生 emoji（risk 显式传 ⚠️），不要机械省略或只用默认图标；勿为换图标改变 kind（仅兼容旧调用省略或非法时按 kind 回退）。',
      ),
    taskId: taskId
      .optional()
      .describe('可选，关联当前目标下的具体任务 ID；仅限同目标已有任务，仍对全目标动态可见。'),
    summary: text
      .max(200)
      .describe(
        '必填，单句只讲一个核心结论（最多 200 字），必须带主语，读者不点开正文也能看懂；操作细节与展开依据下沉到 content 或附件，短消息可只填 summary 而省略 content。不写空洞流程词或无意义工作量统计。',
      ),
    content: z
      .string()
      .max(
        800,
        'content 超过 800 字上限：请提炼正文，将详细长文保存为 Markdown 或静态 HTML 文件并通过 attachments 引用；禁止静默截断或拆条绕限。',
      )
      .optional()
      .describe(
        '可选补充正文（最多 800 字），支持 Markdown。多要点时用短小标题或加粗分组、关键判断与对比数字用 **粗体**、真正须关注的风险或行动单行用 > 引用强调、并列用 - 列表（有序才编号）、一项一意，避免成段堆砌、整段加粗或简单事实强套格式；一句说清或与 summary 重复时不写，长文改存 Markdown 或静态 HTML 文件通过 attachments 引用，禁止截断或拆条绕限。',
      ),
    attachments: z
      .array(progressAttachmentInput)
      .max(8)
      .optional()
      .describe(
        '可选引用附件（最多 8 个），支持当前可信来源会话已注册的 artifactId 或工作区精确文件路径；仅存引用，不额外向对话发卡片。',
      ),
    cover: progressCoverInput
      .optional()
      .describe('可选封面配图，支持当前可信来源会话的已注册图片 artifactId 或工作区精确图片路径。'),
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
    progressId: text
      .max(128)
      .optional()
      .describe('按 progressId 精确回查本目标下的单条进展（含类型、任务与附件元信息）。'),
    ...pagination,
  }),
  tasks_create: z.strictObject({
    worker: z
      .enum(['human', 'agent'])
      .describe(
        'Required. Set explicitly by who performs the work: human for a specific action that cannot be delegated or is explicitly reserved for the user (explain what the user needs to do and include actionable materials/links); agent for cross-turn work the Agent can advance within Goal scope and authorization. Use confirmation on the original agent task for decision points instead of creating a separate human task.',
      ),
    title: text.describe('Concrete action and object of the task; do not record progress here.'),
    description: text.describe(
      'Task definition, scope, expected deliverable, current actionable milestone, and verified Markdown links. Maintain batch scope and per-item facts incrementally; do not append execution logs or notification history.',
    ),
    doneWhen: strings
      .optional()
      .describe(
        'Verifiable completion criteria (optional); do not record progress here. Reminders, read receipts, verbal acknowledgments, or cycle end do not constitute completion.',
      ),
    dependsOn: dependsOn
      .optional()
      .describe(`${dependsOnHint} Only Goal-owned tasks may declare prerequisites.`),
    checkAt: taskTime.describe(
      'Checkpoint or provisional review time. When no hard deadline is specified, set a conservative future check time without presenting it as a hard commitment. Delivers a check trigger to the owning session without executing automatically.',
    ),
    dueAt: taskTime.describe(
      'Hard deadline: set only when explicitly stated by the user or source; use null otherwise instead of filling in a provisional review date.',
    ),
  }),
  tasks_get: z.strictObject({ taskId }),
  tasks_list: z.strictObject({
    scope: z
      .enum(['current', 'all'])
      .default('current')
      .describe(
        'current: list only tasks owned by the current Goal or conversation; all: list all tasks for the current subject (read-only across owners).',
      ),
    worker: z.enum(['human', 'agent']).optional().describe('Filter by task worker.'),
    state: z
      .enum(['open', 'in_progress', 'awaiting_confirmation', 'done', 'closed'])
      .optional()
      .describe('Filter by task state.'),
    ...pagination,
  }),
  tasks_edit: z.strictObject({
    taskId,
    expectedRevision: revision,
    patch: z
      .strictObject({
        worker: z
          .enum(['human', 'agent'])
          .optional()
          .describe(
            'Update ownership to match who performs the work. Confirm with the user before changing from agent to human; use confirmation on the original agent task for approval or decision points.',
          ),
        title: text
          .optional()
          .describe('Concrete action and object of the task; do not record progress here.'),
        description: text
          .optional()
          .describe(
            'Maintain task definition, current actionable milestone, compatible batch scope, per-item facts, and verified Markdown links without appending execution logs or notification history. When waiting on missing external source text, note the lead and pending source on the first line and replace it once verified. Only set state to in_progress for this when worker=agent and current state is open or in_progress; for human or awaiting_confirmation tasks, update description only and omit state.',
          ),
        doneWhen: listEdit
          .optional()
          .describe('Edit verifiable completion criteria; do not record progress here.'),
        dependsOn: dependsOn
          .optional()
          .describe(`Replace the full prerequisite list. ${dependsOnHint}`),
        checkAt: taskTime,
        dueAt: taskTime,
        confirmation: TaskConfirmationInputSchema.optional().describe(
          'Submit confirmation materials on the original agent task and move it to awaiting_confirmation instead of creating a human task. The user answers through the UI to resume automatically; the model must not answer on the user’s behalf or clear awaiting_confirmation.',
        ),
        state: z
          .enum(['open', 'in_progress', 'awaiting_confirmation', 'done', 'closed'])
          .optional()
          .describe(
            'done means the task is completed; require verification or completion evidence (for worker=human, either explicit user confirmation or verified completion of the deliverable in the original source—a verbal acknowledgment alone is not completion). Re-reading a notification preview does not verify missing source text. Reopen only if marked done by mistake.',
          ),
      })
      .refine(nonEmpty, 'patch must not be empty')
      .meta({ minProperties: 1 }),
  }),
  tasks_delete: z.strictObject({ taskId, expectedRevision: revision }),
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
    '向用户发布面向异步阅读的进展，进入「动态」。对照最近已发布进展（不含 legacy，必要时按 progressId 回查），仅在有实质新结果、有价值发现、风险或待决事项时调用；时间经过、定时触发或例行检查完成不构成发布理由，无实质增量可静默。查询失败不等于无变化，排查写 note/；直接提问在原会话答复。每次决定发布后须主动显式传入 kind（update/insight/risk）与贴合具体主题的单个原生 emoji（risk 显式传 ⚠️，勿为换图标改变分类）。summary 为可独立读懂的单句核心结论（≤200 字），一句说清可省略 content；新发 content 最多 800 字，长文存为 Markdown 或静态 HTML 文件经 attachments 引用，禁止截断或拆条绕限，配图经 cover 或正文工作区图片引用，不额外发对话产物卡。每个目标每 3 小时（北京时间固定窗口）最多 2 次，超出拒绝且不写入；仅重大问题用 force。不通知主聊，紧急事项另用 goals_notify。已发布不可修改或删除。',
  goals_list_progress:
    '按时间倒序分页查看目标历史进展，或传 progressId 按 ID 精确回查本目标单条进展（含类型、任务与附件元信息）；legacy 为 true 的是迁移前的旧记录，只读。nextCursor 存在表示未读完。',
  tasks_create:
    'Creates a lightweight task (initial state open; does not create a session or execute automatically) to track a concrete follow-up across turns, with worker (human or agent) set explicitly by who performs the work. Check for duplicates first (tasks_list) and update/merge compatible items instead of creating duplicates. Ownership is bound by the host; align with the user before out-of-scope actions or unclear responsibility. checkAt/dueAt deliver a check trigger to the owning session without auto-completing or scheduling the next cycle; use Schedule for recurrence. Follow session rules and hh-goal guides for creation boundaries and batching.',
  tasks_get: 'Reads full task details and current revision.',
  tasks_list:
    'Lists tasks with pagination, including done tasks. Defaults to the current Goal or conversation; scope=all lists all tasks (read-only across owners). Sorted by unfinished first, human-owned first, then newest first. open with empty blockedBy means no unfinished prerequisites. worker=human does not grant authorization to perform user-only actions on the user’s behalf. Does not include execution logs.',
  tasks_edit:
    'Updates task details, worker, dependencies, timing, or state (current owner only). Maintain fields incrementally as facts change; mark done only when completion criteria are met (does not auto-complete the Goal). Adjust checkAt reasonably when unfinished; do not alter an explicit hard dueAt or overwrite an old task for the next cycle. Routine description updates, compatible batch maintenance, and evidence-backed done updates may be applied directly; confirm with the user before changing agent to human or setting a human task to closed.',
  tasks_delete:
    'Deletes a task that is no longer needed and removes it from other tasks’ prerequisites. Confirm explicitly with the user before deleting a worker=human task.',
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
