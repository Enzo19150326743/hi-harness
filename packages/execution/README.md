# Execution

同一 Run 可以同时等待多个审批；审批结清与 started 事件均保留其他尚未答复的审批，全部结清才恢复 running。异步原生审批提交错误直接交回调用方，不提前报告已批准或重发原执行。

`respondUserInput(context, runId, requestId, answers)` 使用原 Run 的在途 handle 回复原生提问；复用 scope / principal 校验，不创建执行，也不在断线后重发。

`createExecutionService({ storage, runtimes, onEvent })` 是唯一 Run 服务。复用既有主聊派发与执行记录，先持久化，再经 Runtime Host 执行；按可信 owner 回投事件。

同一 ExecutionService 的所有账号和会话共用 `maxConcurrentRuns` 个执行名额，默认 4 个。会话层将用户直接发起的消息标为 `interactive`，其他来源和未标注的请求进入 `background`。并发上限大于 1 时，为用户保留一个名额，默认后台最多同时运行 3 个。只有一个名额时两类请求共用它。已开始的请求不会被抢占。

两队各按到达顺序派发。后台有请求在等时，连续派发 3 个交互请求后，下一个可供后台使用的名额优先给后台。保留的用户名额不受这条规则限制。

先持久化 `queued`，获得名额后写入 `starting`，再调用原生执行器。等待时可以取消，超过 `latestStartAt` 的请求不会发出。发送中尚未取得原生句柄时，取消先记为 `cancelling`，拿到句柄后再中断。中断回执不能代替最终结果。关停会取消等待者。重启发现遗留的 `queued` 请求时将其标为取消，不自动重发。已取得原生回执但结果未知时，本实例保留名额，直到核对到终态。此限制不涵盖会话准备和独立推理调用。

- `submit(context, { owner, idempotencyKey, context: pack, runtimeProfileId, runtimeSessionId })`：一次请求一次派发。当前只支持 conversation owner，其他 owner 显式拒绝。
- `executionRunId(context, owner, idempotencyKey)`：消息层与执行层共用的稳定身份计算。
- `get` / `reconcile(context, runId, profileId?)`：读取执行记录，核对原执行并按确认结果落库。重启后从同一 scope / 主体的账本加载 Profile 和原生 Session/Run 回执，交给 Runtime Host 只读核对；旧记录的 Profile 由持久 Conversation Session 补齐。缺少身份、原生结果仍未知或适配器不支持时保留 unknown_outcome，不重派发。
- `cancel(context, runId)`：请求原执行中止并返回当前记录；接纳不等于取消终态。`respondApproval` 答复原审批；`close` 释放在途任务。
- `steer(context, runId, instruction)`：按 scope、principal 和 Run 查找在途 handle，经 Runtime Host 转交原生 Harness；只接受非空文本，不改变会话配置，不另起 Run。返回原生接纳事实，不代表模型已执行要求；不支持和结果未知不自动排队或重试。

```ts
const receipt = await execution.steer(context, run.runId, '只查询 Goal，不修改文件。');
// accepted：请求被接纳。OpenClaw 可能返回 current-or-next-turn；不能再次排队。
// not_supported：未交付，可由调用方明确选择下一轮。
// unknown：可能已经交付，不重发；保留 nativeInputId 用于原生核对。
```

Codex 按原 turn 定位；OpenClaw 按托管会话交付，`disposition:'current-or-next-turn'` 和 `nativeInputId` 原样返回。该输入的后续原生执行不会被归入原 Run；完整后续执行回投尚未接入。精确差异见 [SDK 控制 API](../harness-adapter/control/README.md#执行-api)。RuntimeAdapter 的 steer 参数为指令字符串，不再传完整 ContextPack。

Conversations 的 ConversationExecutionPort 是此服务的持久桥接适配，不是第二个 Run 调度器。消息归 Conversations，产品 `RuntimeAdapter` 转换归本包，领域动作归 Adapter，原生协议映射归 Driver，Host 管理连接与资源路由；Goal / Scheduler owner、跨进程恢复在途执行控制与完整结果交付账本未实现。

## Harness 产品接入

`createHarnessRuntime(bindingInput)` 将 Host 提供的已授权 Harness 资源转换为产品 `RuntimeAdapter`：核对 scope / owner 与冻结配置，维护产品与原生 Session / Run 关联，转换执行、审批、用量和结果；领域能力推导交给 Adapter。Runtime 使用 `describeActions.inheritedTools` 选择实际继承且获授权的默认工具，显式选择不改写，名称 / 说明 / Schema 精确校验仍由 Adapter 执行。它不创建第二个 Run 调度器。

`runHarnessInference(harness, input, onUsage)` 通过 Adapter 执行一次无宿主工具的独立推理，观察原生用量并返回原结果；Host 负责连接和资源释放。应用 bootstrap 将产品执行绑定交给 Runtime，将独立推理函数交给发行装配。原生结果未知仍保留未知，不重新派发。

验收：重复提交一次派发、owner 与 ContextPack 一致、错误身份拒绝、取消与审批绑定原 Run、未知不误判或重跑；steer 贯通 Runtime Host / SDK，回执原样返回，其他 principal/scope、空指令、缺失/结束 Run 拒绝，干预不增加派发次数。相关回归见[steering-idempotency.integration.test.mjs](../../tests/conversations/steering-idempotency.integration.test.mjs)。

Run 与 ContextPack 必须同 scope；同幂等键不同冻结请求拒绝。工具/文本事件先持久写入 Conversation Run 记录，再推进执行账本终态，避免终态先到导致回复丢失。

适配器在明确的终态回执中提供安全错误分类。原生观察流中断或无终态就关闭时，持久记录结果待核对。派发之前的准备失败可直接结清，不阻塞下一轮。

原生核对提供完整最终文本时，先以稳定 itemId 的替换事件保存，再保存终态和执行账本。进程内重入复用原 Run 的已确认结果，不重新派发原生执行。

`canSteerCurrent(context, runId)` 和 `steer` 使用同一个在途 Run 句柄，Runtime Host 据此找到执行该 Run 的连接。即使其他会话触发了空闲连接回收，仍向原连接查询当前轮追加能力。没有在途句柄或缺少能力字段时视为不支持。若检查后 Run 已结束或在途句柄已释放，`steer` 返回 `not_supported/run_not_active`，表示本次追加尚未交给执行器。

网关接纳事件只保存关联，不提前把 Run 记为 running；收到 started 才推进。结果未知的执行可通过只读操作核对，未确认时保持 unknown_outcome。
