# 控制客户端

Codex 的 `item/tool/requestUserInput` 映射为 `user-input.requested`；`respondUserInput(runId, requestId, answers)` 按原请求返回选项或自定义文本，每题空数组表示跳过，多题统一答复。重复、错误题号及结束后的回答拒绝；原生撤回、中断或终态使问题过期。默认启用 `default_mode_request_user_input`，允许普通模式提问。当前只支持 Codex 的非 secret 问题；其他 Harness 尚未接入。

## 职责与目标

管理托管会话与原生身份的关联，发起 Agent 执行、观察进展、查询结果及取消。恢复须续接同一原生会话，关闭仅释放拥有的资源；业务历史、目标判断和副作用对账归调用方。

接纳、执行、取消请求和终态分别确认。等待超时或断线保留结果未知，查询与重放不得再次执行。安装插件不自动授予会话控制权限。

## 验收

- 创建、查询、列举、关闭与恢复均有真实绑定，用户和会话隔离；不接管未托管会话。
- 会话、执行与验收记录绑定实际配置版本；配置变更后，不得静默复用旧会话绑定或将旧验收结果视为新配置有效。
- 同会话连续调用承接未再次输入的合成事实；关闭及重启后恢复原身份，无法恢复时明确暴露缺口，不静默新建。
- 成功、失败和取消结果可核对；取消接受不等于取消完成，停止等待不等于取消执行。
- 重复请求、并发观察、回执丢失及迟到终态不产生额外会话或执行；对账不能确认时保留未知，不自动重跑。
- 单次取消、关闭和释放不影响其他执行；仍在执行的会话不误报已关闭。

[共同验收](../README.md#共同验收)

`getSession(id).outcomeUnknown` 标记未确认执行；有原生身份时，`pendingRunId` 随 receipt 保存。`await reconcileRun(id)` 只查询该执行，终态解除锁定；未知继续拒绝 `run/closeSession`。未知 receipt 可在新实例恢复，但必须先对账；没有准确执行身份时拒绝盲目恢复。`dispose` 不证明原生执行或副作用已停止，在途宿主工具会阻止释放。

- Codex 按 turn ID 读取原生历史；启动回执本身丢失且没有 turn ID 时无法自动对账。
- OpenCode 在提交前分配原生 user message ID（即 `RunResult.nativeId`），按 `parentID` 查询回答；查询最近 100 条消息，证据超出窗口时保持未知。
- OpenClaw 按 run ID + session key 保留每个绑定最近一次原生终态，支持当前连接的迟到事件回收。Gateway 历史缺少持久化执行关联，断线漏失或进程重启后保持未知，不用最近回答推断成功。

```ts
const result = await sdk.run(session.id, 'Call probe.');
if (result.status === 'unknown' && sdk.getSession(session.id).pendingRunId) {
  const recovered = await sdk.reconcileRun(session.id); // Read only; unknown is not retry permission.
  console.log(recovered.status);
}
```

## 会话配置

```ts
const options = {
  systemPrompt: '只处理这个 Goal 的需求。',
  toolNames: ['goals_get', 'tasks_list'],
  cwd: '/absolute/goal-workspace',
};
const goal = await sdk.createConversation(options);
// 关闭后恢复时传同一份 options；receipt 本身不包含指令、工具实现或 cwd。
await sdk.closeSession(goal.id);
const restored = await sdk.resumeSession(goal, options);
```

`systemPrompt` 追加到已挂载扩展的共同指令；`toolNames` 只选择已挂载工具，省略保留全部，`[]` 不暴露宿主工具；未知工具在创建前拒绝。白名单同时约束声明和执行，不控制 Harness 自带工具，也不替代业务授权。`cwd` 必须是原生运行端的绝对路径，不是文件系统沙箱。每个会话固定自己的配置，修改需新建会话；其他会话不受影响。

Codex 映射到 thread 的指令、动态工具和 cwd。OpenClaw 指令/工具需配套 `ExtensionBridge` 与 `createOpenClawBridgePlugin`；cwd 映射到 Gateway 的 `sessions.create`。当前目标为 `2026.10.9`，旧版 `2026.4.2` 不支持该字段，明确失败，不降级到默认目录。OpenCode 暂不支持会话级 cwd。

`env` 是可信宿主提供的非敏感命令上下文，采用合法环境变量名与不含 NUL 的字符串值。SDK 复制并将其计入会话指纹；恢复需传同一份值。Codex、Pi 声明 `sessionEnvironment` 能力，其他驱动明确拒绝。代理认证等敏感或动态环境仍由 `ShellEnvironment` 提供，不放入会话快照。

Codex 的预建旁聊在绑定 `env` 前须已持久化：hi harness 首次发送会先为新线程命名。SDK 确认历史可读后才释放预建写连接并重新加载配置；尚未命名、没有历史的空线程明确拒绝，保留原写连接供宿主完成命名。

验证会话隔离时，给两个并行会话配置不同的指令、工具和工作目录。分别检查创建、执行和恢复后的配置，确认未选工具无法执行，恢复时传入不同配置会被拒绝。若 Codex 会话的写连接被外部查看器占用，先关闭该查看器再恢复。

## 执行 API

调用前通过 `describe()` 获取当前连接的控制能力。宿主通过执行事件更新业务状态，Trace 仅用于诊断。

```ts
const info = await sdk.describe(); // 原生版本、连接状态、控制能力；不保证模型账号可用
const run = sdk.startRun(session.id, '查询当前 Goal', {
  authorizeTool: async (request) => policy.authorize(request), // allow | deny | ask
});
const controls = {
  stop: () => sdk.interrupt(run.id),
  addInstruction: (text: string) => sdk.steer(run.id, text),
};
const accepted = await run.accepted; // accepted 或 unknown，不等待执行结束
for await (const event of run.events()) {
  await executionLedger.append(event); // 产品保存；SDK 不写执行账本
  if (event.type === 'approval.requested') {
    const decision = await policy.decide(event.request); // 可等待端上审批
    await sdk.respondApproval(run.id, event.request.id, decision); // 批准或拒绝，等待提交确认
  }
  await frontend.deliver(event);
}
const result = await run.result;
sdk.releaseRun(run.id);
```

`policy/executionLedger/frontend` 由宿主提供。生产中将事件消费与等待人工答复分开，避免等待审批时阻塞其他事件交付；收到的命令与文本按不可信数据展示。

- `describe()`：连接成功与控制权限分别判断。OpenClaw 根据原生方法、事件及握手实际授予的 scopes 报告能力；未授予 write/approvals 的连接不标记可停止/审批，不使用客户端请求的权限冒充已授权。`2026.4.2` 漏报 `sessions.resolve` 的公告，仅对这个已验证版本兼容恢复能力；其他版本不猜测。
- `startRun(sessionId, text, options?)`：立即返回 `RunHandle`，不等同于原生接纳。`accepted` 给出 SDK/native 身份；启动回执丢失返回 unknown，不重新发送。`result` 回收原生结果或 unknown；本地前置拒绝则 reject。
- `getRun(runId)`：取当前实例的句柄；`releaseRun(runId)` 只释放已停止观察的内存记录。新实例不能靠 SDK Run ID 重建控制，须由上层保存 Session/native 身份并对账。
- `run.events({afterSequence?, signal?})`：独立订阅输出增量/替换、工具开始/结束、审批请求/答复及完成/未知；序号在单 Run 内递增。最多保留 1024 条、4 MiB，缺口显式抛错；不是持久重放。取消订阅不取消执行。unknown 表示观察结束，不能当作失败终态。
- `interrupt(runId)`：原生接受停止请求后返回 accepted（OpenClaw 同时校验 aborted 与原 run ID）；仍须等待 cancelled 终态。
- `steer(runId, text)`：运行中追加非空指令；不撤销已完成的工具副作用。Codex 按 thread + expectedTurnId 交付，返回 `{status:'accepted'}`。OpenClaw 2026.10.9+ 通过 `chat.send(queueMode:'steer')` 交付，返回 `{status:'accepted', disposition:'current-or-next-turn', nativeInputId}`：原生按会话选择活动执行，无法注入或已结束时可能转入下一轮，不能承诺准确命中原 Run。`nativeInputId` 是新增输入身份，不是原执行 ID；原 Run 的事件和结果仍只属于原 Run，不包含原生后续执行。需要独占托管会话，后续输入的终态及回投由宿主跟踪。原生接纳不等于模型已消费；断线或回执不匹配返回 `{status:'unknown', nativeInputId}`，不得重发。旧版或无写权限返回 `{status:'not_supported', disposition:'next-turn'}`，SDK 不排队、不取消重跑；已结束的 Run 和空指令拒绝。
- `respondApproval(runId, approvalId, 'allow'|'deny')`：提交一次 Policy 决定；Codex 和宿主工具继续原请求/原 Promise；重复、过期和跨 Run 答复拒绝。调用方应等待返回值；Driver 可向 `execution.approve` 提供异步提交函数，确认成功后才发布 `approval.resolved`，提交失败保留待审批。该事件不代表工具执行完成，原生是否继续以随后执行事件为准。停止、超时及结束使待审批失效。`kind:'resource'` 表达具体资源授权，仅接受 allow/deny；授权持续范围由 Driver 的 details 明确展示，不能转换为 allow-session。
- `authorizeTool` 在 schema 校验后、副作用前调用。默认工具已由宿主授权；返回 ask 才暂停发出公共审批事件。互动审批使用 `startRun`；`run()` 是等待完成的兼容入口。原生审批只接受单次 allow/deny，不扩大到永久授权。

Codex 原生审批按 thread/turn/request 路由；可配置审批策略与 sandbox。OpenClaw 原生 exec 审批只有 session key，`scope:'session'` 明确表示此限制，不能宣称准确归属某个原生 Run；宿主须独占托管会话。共享会话或要求精确 Run 审批时由 Policy 拒绝，改用带准确 callId 的宿主工具路径。当前 OpenClaw Gateway exec 审批会先返回 pending 工具结果，再异步执行及回投，不能承诺暂停并续跑同一 Run；能力标记 `nativeApprovals: 'session-followup'`，请求标记 `continuation: 'native-followup'`。Codex 和宿主工具标记 `continuation: 'same-run'`。要求同 Run 续跑的业务应使用宿主工具审批路径；观察结束后待审批失效。原生等待超时不会被重新派发。

Host 管理账号、Profile、连接与工作目录的真实资源作用域；Conversations 保存产品会话绑定，Policy 决定权限，Execution 负责产品执行转换、账本、游标、重连补发和结果回投。Adapter 提供领域动作与在途控制，Driver 映射原生协议。

## Codex 与 OpenClaw 控制验收

- 两端：回执早于终态；同一 Run 可并行订阅文本增量、工具开始/结束与终态，序号和原生身份可核对。慢消费者缺口明确；断线未知不重发。停止订阅不影响 Agent。
- Codex：按 turn 身份停止/steer；原生命令/文件审批批准和拒绝均续接原请求，未知或其他 turn 的请求不得批准。
- OpenClaw：按 run ID + session key 停止；文本快照转换为增量或替换，不重复拼接。steer 核对下一次模型输入包含新指令、原 Run 结果身份不变、输入 ID 与原 Run ID 不混用；回执缺失不重发，旧版/权限不足不发送。使用原生 `chat.send(queueMode:'steer')`，不使用 `chat.inject` 或会执行中断的旧别名 `sessions.steer`。原生审批标记会话范围，批准/拒绝交回同一 approval ID。
- 两端宿主工具：ask 时副作用为零；批准后原调用只执行一次，拒绝、过期、重复答复、停止均不重复执行。Policy 的错误不得默认放行。
- 真实原生会话与截图为最终凭据；单元/协议/合成模型用例只补充自动化覆盖，不代替完整人审验收。

OpenClaw 的 `aborted` 事件只能确认原生会话报告了中止。要判断模型服务是否停止生成，需要核对对应服务的请求记录或上游响应流。不同服务须分别验证。

在仓库根目录运行原生控制用例。将 `HH_OPENCLAW_COMMAND` 指向本机的 OpenClaw 可执行文件。真实模型的运行条件见[共同验收](../README.md#共同验收)。

```sh
HH_NATIVE_CODEX=1 HH_NATIVE_OPENCLAW=1 HH_OPENCLAW_COMMAND=/absolute/openclaw \
  node --test packages/harness-adapter/tests/{codex,openclaw}-controls.native.test.mjs
```

## 执行状态与回执

受控执行在原生接纳后不受固定总时限结束；工具、观察和控制保持到原生终态或实际控制连接失效。SDK 在调用 driver 前确认 Run 已结束时抛出 `RunNotActiveError`（仍为 Error），供宿主明确识别未发送；原生 RPC 发出后的错误仍是未知交付，不能据此重投。`describe().capabilities.currentRunSteer` 表示追加仍归于被观察的原生 Run；目前 Codex 提供，OpenClaw 的 current-or-next-turn 不提供此保证。

DriverExecution.admitted 仅关联网关接纳；started 才确认原生开始，旧驱动直接 started 仍会先发 run.accepted。没有持久事件 ACK 或恢复派发协议。工具 Schema、Policy 和前置 Hook 在 execute 前拒绝时抛出带 code=tool_not_executed 的 Error；执行后的异常不能据此认定未产生副作用。

Driver 的 callTool 可选传入同步 beforeExecute 检查，在 Schema、Policy 和前置 Hook 完成后、实际 execute 前调用；抛错沿 tool_not_executed 拒绝路径返回。省略该参数的 Driver 和原生插件保持原调用行为；此检查不能回滚已经执行的副作用。

缓存输入、推理输出是输入/输出的子集，不额外加到 total。按原生 thread/turn 绑定；首个通知只取 last，后续取 total 的非负增量，重复/倒退快照不累加，避免恢复会话时计入历史。原生可选用量数据缺失或无效时不生成事件，也不影响业务结果；不按字符估算。unknown/取消/失败保留已经观测到的数量，不代表最终完整账单；重启对账不能补齐原生未提供的历史用量。此事件不包含正文、不触发日志输出或网络上报。[Codex 用量集成测试](../../harness-driver-codex/tests/token-usage.integration.test.mjs) 用协议夹具检查累计与去重。[原生用量验收](../tests/codex-token-usage.native.test.mjs) 使用真实 Codex CLI 和合成 Responses。

宿主可在 SessionOptions 指定 `purpose: "sidechat"`，该会话用途进入 Snapshot 和配置指纹，供驱动创建旁聊原生身份；不改变工具、指令或执行权限。省略时保持原行为。
