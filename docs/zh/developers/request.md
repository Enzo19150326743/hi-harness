# 跟踪一次请求

以周五发布为例，跟踪一次请求怎样经过客户端、网关和执行器。产品服务维护目标和进展，运行时驱动连接实际执行工作的智能体。

## 远程请求怎样进入同一个网关

客户端 SDK 的目标、对话和附件接口可通过直连或 Hub 访问同一个 Runtime。两条加密路径共用受限 Gateway。Runtime 校验设备密钥、设备授权和账号会话。Hub 只转发加密数据。

在有主机管理权限的客户端上，使用正式账号和 `createDeviceClient(transport)` 生成邀请。开启 HTTPS 直连后，调用 `createPairing({ transport: 'direct-e2ee' })`。已配置 Hub 时可调用 `createPairing({ transport: 'hub' })`。原有的 `createPairing()` 保留 TLS 直连行为。同一账号新签发的邀请使上一份失效。

设备建立加密连接后，通过 `session()` 读取 Runtime、账号和可用加密路径。保存连接时按 Runtime 和账号区分。切换路径继续校验同一主机密钥。撤销设备后，两条路径都无法继续访问。

## 管理 Runtime 主机上的 Gemini API Key

v1.3.0 支持通过以下接口分别管理 Antigravity 和 Gemini CLI 的 Gemini API 密钥。两者也可以沿用各自的 CLI 登录。

对 `antigravity` 和 `gemini`，客户端 SDK 通过 `GET /v1/harness-installations/{kind}/setup` 读取设置，通过 `POST /v1/harness-installations/{kind}/configure` 保存或清除密钥。两项操作都需要主机管理权限。桌面端管理本机 Runtime 时，代理会先验证登录账号，再使用设备凭证。OpenCode 和 OpenClaw 的 `/connect` 请求继续使用账号凭证。

当 `savedCredentialUnreadable` 为 `true` 时，CLI 仍可沿用原有登录方式。替换密钥前，需要管理员通过 `{ "clear": true }` 重置已保存的密钥。

## 核对旁聊超时的输入

旁聊用户消息在提交执行前准备超时，Runtime 会让原轮次留在队首，重新校验权限并自动重试一次。重试较慢时，系统会等待完成，用户可停止，服务重启后可继续处理。例如，后发的“继续”会排在原问题之后。快照返回 `retryingPreparationTurnId` 时，界面应显示进度，无需重发原问题。点击停止时调用 `cancelTurn(conversationId, retryingPreparationTurnId)`，只取消这一轮。

旧版本可能在准备超时后结束轮次。这些失败消息会带有 `preparationTimedOut: true`，仍需执行时请手动重发。两种标记都不能作为交付结果不确定时重放请求的依据。

## 登录 WorkBuddy

通过 `GET /v1/harness-installations/workbuddy/status` 检查安装。安装或更新 CLI 时，本机管理员可调用 `POST /v1/harness-installations/workbuddy/install` 或客户端 SDK 的 `installHarness('workbuddy')`。每次安装都会解析 npm 的 `latest` 标签，成功后返回已验证的 CLI 版本。查询状态不会触发更新。服务在正式目录验证新入口后才切换版本，升级失败时保留原入口。另行通过 `POST /v1/harness-installations/workbuddy/configure` 发起登录。使用客户端 SDK 时调用 `startWorkBuddyLogin()`。已有有效登录态时，模型发现成功后返回 `completed`。收到 `started` 时，将返回的 `authorizationUrl` 显示为浏览器链接，轮询 `harnessSetupStatus('workbuddy')`，直到 `actionPending` 变为假。请勿将链接写入日志或持久化存储。调用 `cancelWorkBuddyLogin()` 可以取消正在进行的登录。登录状态只对应当前 CLI 入口。重启后读取状态会检查已有凭据，不会启动交互式登录。若无法验证旁聊保存的原生会话，聊天状态会报告 `runtime_session_validation_unavailable`，服务不会发送本轮提示。

服务启动检测到的 CLI，通过带密码的本机回环 HTTP 连接。Runtime 重启后，主聊和 Goal 聊天从 hi harness 的历史消息重建上下文。只有旁聊（`purpose === 'history'`）会通过 ACP `session/load` 续接已保存的 `nativeSessionId`。驱动在发送消息前确认模型和推理强度。恢复失败时向调用方返回错误。连接中断后驱动不会自动重发消息。

## 发送聊天图片

桌面端新建旁聊时，第一条消息可以只发图片。没有配文时，Runtime 用第一个附件的文件名作为标题。重试同一次发送时，沿用草稿和消息的 ID，并保留手动设置的标题。

网关在 Runtime 主机上解析已上传的附件 ID。会话队列只选取本次用户消息以及首次随本轮发送的暂存用户消息中的附件。恢复历史、引用消息和补发回复时会保留文字，不会重新打开旧附件。例如，重启后即使之前的截图已删除，仍可追问上次的回答。如需模型重新查看图片内容，请再次添加图片。

对于接收图片数据或图片链接的执行器，每轮最多发送 8 张不同的图片，每张不超过 20 MiB。内嵌图片在 Base64 编码前合计不超过 40 MiB。若新图片在准备阶段被拒绝，请修正附件后重新发送。若无法确认请求是否已送达，使用相同的消息 ID 重试时，服务会核对原执行结果，避免重复执行。

## 设置助手回复的格式

桌面、Web 和移动端都用 Markdown 渲染助手回复。正文保留段内换行，支持六级标题、粗体、斜体、删除线、引用、分隔线、嵌套列表、只读任务清单、按列对齐的表格、HTTP(S) 链接、行内代码和代码块。移动端的链接文字保留行内格式，表格行内代码中的转义竖线显示为单个竖线。用户消息保留原始格式符号。客户端不会执行原始 HTML。

在桌面端，点击回复中的 `[周报](weekly.md)` 可在右栏查看文件的当前内容，无需注册为产物。相对路径从原执行的工作目录解析，预览绝对路径和本机 `file://` 链接也需要原目录的访问权限。Windows 盘符路径支持正斜杠和反斜杠。导入的会话需要宿主核实工作目录后才能预览文件。在主聊、目标会话和旁聊中，打开、定位文件或将文件添加到草稿时，均按原工作目录核验，分叉后也一样。执行详情中的链接按该次执行的目录核验。历史消息也支持预览 `<file:///project/report.md>` 这样的独立链接。预览时会重新检查消息可见性。通过消息、产物或执行记录访问旁聊本地保存的文件时，当前主体与委托必须和原执行一致。打开或定位用户消息中的上传文件时，桌面端按附件 ID 在当前工作区核验文件。网页、文件和图片共用右侧预览栏。切换标签会重新加载内容，可单独关闭标签或选择**关闭所有预览**。拖动分隔线可调宽，双击恢复默认宽度。离开会话时预览会关闭。桌面端在右栏使用独立 WebView 打开 HTTP(S) 链接和网页产物。网站可在临时浏览会话中执行脚本、提交表单，无法调用聊天宿主接口。需要使用常用浏览器的登录态时，可点**打开原链接**。下载型响应不会自动打开。

安装版桌面端可预览 5 MiB 以内的 Markdown、沙箱中的 HTML、UTF-8 文本和代码。SVG 以源码显示。PNG、JPEG、GIF、WebP、WAV 和本地文档预览上限为 20 MiB。PDF 使用 WebView 内置阅读器。PowerPoint（.ppt、.pptx）、Excel（.xls、.xlsx）和 Word（.doc、.docx）使用 macOS 快速查看或 Windows 已注册的预览处理程序。应用不会把本地文件上传给在线预览服务。系统无法预览时，可点击文件名定位原文件。点击文件夹会打开该目录。安装包、压缩包、其他不支持预览的文件和过大的文件会在 Finder 或文件资源管理器中定位。点击安装包不会运行它。

连续打开多个可预览文件时，可以在标签间切换。点击路径栏的文件夹图标可定位文件。Markdown 和 HTML 支持在渲染结果与源码之间切换。

定位原目录外的文件时，请在系统弹窗中核对完整路径。确认只对本次定位有效，不授予读取权限。

用下面的助手回复检查列表编号和任务状态。第一项从 3 开始，嵌套清单分别显示已勾选和未勾选状态。最后一项同时显示编号 4 和未勾选的复选框。点击链接可打开指南，行内代码保留星号和两个连续空格。

```md
3. 检查**变更**
   - [x] 阅读[指南][docs]

   - [ ] 检查 `**原文  示例**`

4. [ ] 发布

[docs]: https://example.org/guide
```

## 读取助手回复中的本地图片

助手可以在两段正文之间插入 `![架构图](<architecture diagram.png>)`。Runtime 保存原始 Markdown，移动端和 Web 收到形如 `/v1/chat/conversations/c1/messages/m1/inline-images/0` 的引用。正文插图不会自动创建附件或产物。

桌面端保留原始 Markdown。对于助手回复中的 `![架构图](file:///work/diagram.png)` 或 `![架构图](/work/diagram.png)`，Gateway 在 `inlineFileImages` 中返回图片目标和原始序号。桌面端按会话 ID、消息 ID 和序号请求图片。手机上传的图片、桌面附件及草稿都通过 `/v1/chat/attachments/{attachmentId}/content` 读取。本地附件链接和对应 ID 同时存在时，图片只显示一次。两个接口都要求身份认证。预览直接复用已加载的图片，无需按路径打开文件。

使用 Client SDK 的 `splitChatInlineImages` 解析正文，传入会话和消息 ID。图片进入可见区域后，把解析得到的路径和已认证的二进制传输方法交给 `readChatInlineImage`。Gateway 每次读取时根据原始回复和从零开始的图片序号定位文件，检查账号、会话和文件访问范围。客户端不能指定文件系统路径。支持不超过 10 MiB 的 PNG、JPEG、GIF 和 WebP。原文件移动或删除后，重新打开对话时图片可能无法显示。

读取旁聊副本或分支中继承的回复时，请传入新旁聊的会话 ID 和消息 ID。Runtime 根据原回复的工作目录和原生会话查找图片。创建分支不会复制图片文件。

## 跟踪主聊派发的旁聊任务

主聊可调用 `sidechat_dispatch`，例如传入 `{"harness":"codex","title":"检查构建","prompt":"运行发布检查。"}`。Runtime 保存标题并将指令入队后，返回 `conversationId`、`title`、`harness` 和 `status`。如果未配置指定的执行器，Runtime 会选用第一个支持旁聊的配置。对比 `requestedHarness` 和 `harness` 即可确认实际使用的执行器。

旁聊首轮和自动续跑沿用派发任务时主聊本轮的权限。可以从返回的 `permission` 查看实际权限。执行器不支持指定模式时，Runtime 会改用 `ask`，并返回 `permissionFallback: "ask"`。如果也不支持 `ask`，任务不会入队。

在 `GET /v1/chat/sidechats` 中按 `conversationId` 查找该任务。由 hi harness 创建的旁聊带有 `sidechatOrigin: "hh"`、执行器类型 `runtimeKind` 和显示名称 `sourceLabel`。从入队到执行中，状态为 `running`。等待审批、失败或结果未知时为 `attention`。成功后 24 小时内为 `review`，之后为 `done`。取消的任务和空闲草稿也显示为 `done`。打开回到列表顶部的旁聊会清除侧栏提示，Runtime 状态保持不变。

由主聊派发的旁聊还带有 `handoff`，记录任务结果送到了哪一步：

| `handoff.status` | 已有记录                                    |
| ---------------- | ------------------------------------------- |
| `pending`        | 主聊中没有保存来自该旁聊的结果。            |
| `received`       | `turnId` 的结果已保存到主聊，尚无汇报记录。 |
| `reported`       | 主聊还写入了一条汇报 `turnId` 结果的输出。  |

当状态为 `received` 时，`sidechat_list` 会在 `resultRef` 中给出引用标识。主聊汇报结果时，在 `request_output` 的 `evidenceRefs` 中引用 `sidechat-result:<turnId>`。没有引用时，即使主聊在接收结果的同一轮回复或提到旁聊标题，状态也保持为 `received`。交接只跟踪派发时的任务，之后的追问不会替换它的结果。旁聊最新一轮的结果得到汇报后，会自动归入已处理。`sidechat_list` 返回相同的 `handoff`，旁聊的后续轮次也会收到该状态，但看不到主聊内容。这些状态都不表示桌面通知已送达，也不表示用户已读。

旁聊列表不展示 hi harness 之外的原生 Codex 会话。打开列表时不会扫描 Codex 历史目录。

## 预览点子

预览消息时，桌面端使用启动点子时的界面语言和通过校验的选项。以下内置点子不需要填写参数。

```ts
const { draft } = await client.previewIdea(idea, crypto.randomUUID(), {}, 'zh-CN');
```

这次请求在启动点子的接口上设置 `previewOnly: true`。宿主返回消息正文，保留记忆推荐，不创建跟进记录，也不发送消息。用户明确点击发送后，桌面端才将预览的正文发到主聊。跳转类点子打开注册的目标页面。带选择器的插件保留原有选择流程。

## 创建并标识目标

客户端 SDK 的 `followGoal` 调用 `POST /v1/goals`。发送用户定义的目标。网关根据已认证的请求确定账户和助手。

```json
{
  "title": "Friday release",
  "description": "跟进尚未完成的发布检查。",
  "rules": ["核实校验值后才关闭校验任务。"]
}
```

返回值为 `Goal`。使用 `goalId` 查询目标，编辑时保留 `revision` 以检测版本冲突。`goalSessionId` 标识目标的执行上下文，`homeConversationId` 标识主会话，二者均由服务分配。

桌面活动记录的 **加以关注** 会把选中事件的 `eventId` 和当时的 `decisionBatchId` 一同放入 `eventReference`。主聊完成判断后，即使该事件被标为 `noAction`、临时材料文件已清理，主聊仍可读取这条事件。较长材料的预览保留事件 ID，供 `events_search` 按需回查。

## 保存手动修改的目标

目标名称最多 120 个字符。编辑进行中或已暂停的目标时，先通过 `GET /v1/goals/{goalId}` 读取详情。将完整表单和读取时的版本号一起提交到 `POST /v1/goals/{goalId}/edit`。规则传空数组即可清空。暂停、恢复和结束仍需单独操作。

```json
{
  "title": "Friday release",
  "description": "Review the remaining checks and flag any release risk.",
  "rules": ["Wait for test results before approving the release."],
  "expectedRevision": 3
}
```

一次保存有变化的表单只会增加一个版本。收到 HTTP 409 时，保留草稿，重新读取目标并核对差异。提交被拒绝或内容未变化时，不发送编辑事件。

服务以 `wake: next` 将变更作为平台事件发给主聊和所属目标会话。保存不会启动执行。保存成功后，若返回的 `notificationUnconfirmed` 非空，列出的会话尚未确认收到通知。保留已保存的版本号，避免重复提交。

## 选择要读的记录

| 记录     | 标识和关键字段                                                        | 客户端可以据此判断什么                                   |
| -------- | --------------------------------------------------------------------- | -------------------------------------------------------- |
| Goal     | `goalId`、`goalSessionId`、`state`、`revision`                        | 活跃目标可以继续跟进，单次执行仍可能处于空闲状态。       |
| Task     | `taskId`、`goalId` 或 `conversationId`、`worker`、`state`、`revision` | 一项任务只归属一个目标或会话。`worker` 表示主要负责人。  |
| Progress | `progressId`、`subject`、`summary`、`content`、`recordedAt`、`actor`  | 已发布的进展只能追加。发布进展本身不改变任务或目标状态。 |

## 从接口追溯到界面

1. 通过 `GET /v1/goals/{goalId}/tasks` 读取待办。编辑任务时使用该任务自己的版本号。
2. 目标会话可以要求执行器读取任务并发布进展。一条聊天回复和一条已保存的进展是两种结果。
3. 读取 `GET /v1/goals/{goalId}/progress`，确认 `subject.id` 指向当前目标。「进展」按日期显示记录，附上可用的目标名称和事项名称。点击任一名称可在「目标」中打开对应内容。

「事项」默认展示需我处理的任务。各状态分组在同一列表中分别分页加载。点击状态会滚动到对应分组，滚动列表时导航也会更新。点击一行查看详情，再次点击收起。可以在列表或详情中确认方案、要求调整。从列表点「要求调整」会同时打开详情和反馈输入框。按 Esc 先关闭输入框。两处都通过 `POST /v1/tasks/{taskId}/confirm` 提交原确认编号和预期任务版本。提交结果不确定时，重试会发送原答复。进行中或已暂停目标的其他任务可以直接编辑，使用与目标页相同的任务接口和版本校验。目标达成或结束后，事项和跟进规则只读。提交新的确认答复会返回冲突，事项状态不变。

将事项字段和完整的完成条件列表一起提交到 `POST /v1/goals/{goalId}/tasks`。例如 `{"action":"update","taskId":"task-1","expectedRevision":3,"patch":{"description":"核对发布说明","doneWhen":{"set":["记录结论"]}}}`。传入空数组可清空条件。保存成功只增加一个版本，版本冲突时所有字段保持不变。

修改事项状态时，向 `POST /v1/tasks/{taskId}/state` 提交 `{"state":"done","expectedRevision":3}`。目标下的事项会通知主聊和所属目标会话。直接归属会话的事项只通知其 `conversationId` 对应的会话。两种情况都使用 `wake: next`。若 `notificationWarnings` 提示投递未确认，状态已经保存，请先到所属会话核对。

后两步的可执行示例在 `tests/goals/goal-execution-progress.e2e.test.mjs`，它使用受控的模型响应。记录定义见 `packages/contracts/src/goal.ts` 和同目录的 `task.ts`，客户端调用见 `packages/client-sdk/src/chat.ts`。

### 查看定时任务执行记录

按 `goalId` 查询定时任务时，桌面端和 `schedules_list` 都按实际投递的目标会话筛选。只有没有投递目标的历史记录才按 `source.goalId` 筛选。

通过 `GET /v1/schedules/{scheduleId}/runs` 查看目标定时任务的执行记录。每页最多十条，按计划触发时间倒序排列，只匹配该计划在当前指定的目标会话中的执行。将返回的 `nextCursor` 按 URL 编码后作为同一计划的 `cursor` 继续读取。记录展示当时的输入和执行状态。仅有触发时间不能判定执行成功，读取历史不会触发执行。

在桌面端目标工作区打开「定时任务」，展开一条执行记录即可查看时间和指令摘要。展开「原始指令」可核对当次完整输入，包括调度器附加的上下文。向下滚动时会自动接上更早的记录。

### 按范围读取进展

指定 `goalId` 时，首个历史页的 `totalCount` 是当前用户在该目标下可见的目标和事项进展总数，不受分页条数或天数限制。桌面工作区每页最多读取 20 条，默认覆盖两个有进展的日期。滚动续载、重试和切换标签时，计数保持不变。收到新进展后按唯一记录更新计数。

- 传入 `goalId` 可在分页前筛选目标。例如 `client.goalUpdatesFeedV2({ goalId, limit: 30 })` 只返回该目标的进展。读取历史和增量时继续使用同一目标，切换目标后重置分页游标和增量序号。
- 用 `GET /v1/goals/{goalId}/progress?scope=goal_only&limit=20` 读取目标整体进展。只有响应中的 `scopeApplied` 为 `goal_only` 时才展示为目标整体进展。旧服务端可能忽略筛选条件。省略范围会返回混合历史。若 `hasLegacy` 为真，另用 `scope=legacy_only` 读取迁移前的只读归档。
- 用 `GET /v1/tasks/{taskId}/progress?goalId={goalId}&limit=20` 读取单个任务的进展。翻页时保持筛选条件不变，把 `nextCursor` 原样作为 `cursor` 传回。正式进展按记录时间倒序，同一时间按序号倒序。
- 全局进展从 `GET /v1/goal-updates/v2/feed?tz=Asia%2FShanghai&days=2&limit=30` 开始。用上次处理完的 `latestSeq` 作为 `afterSeq` 获取新增和补录记录。即使后续请求失败，也要将成功批次交给已打开的时间线。历史翻页不能推进这个序号。

### 发布与查看进展

目标 Agent 调用 `goals_publish_progress` 时，填写当前 `goalId`、可独立阅读的 `summary`、分类 `kind`（`update`、`insight` 或 `risk`）和单个贴切的 `emoji`。只在进展属于该目标下的某个具体任务时填写 `taskId`。可选的 Markdown 正文 `content` 最长为 800 个 UTF-16 代码单元。更长的材料通过 Markdown 或静态 HTML 附件交付。历史长文仍可读取。

```json
{
  "goalId": "example-goal",
  "kind": "update",
  "emoji": "📊",
  "summary": "本周用量报告已完成。",
  "attachments": [{ "path": "reports/weekly.md", "title": "每周用量" }]
}
```

请使用授权工作区内的文件并保留原件。通过 `GET /v1/goal-updates/v2/items/{progressId}` 取得详情，再用返回的附件引用请求 `GET /v1/goal-updates/v2/items/{progressId}/attachments/{ref}/preview`。回执中的当日发布量仅供参考。例行检查没有产生有价值的新变化时，可以不发进展。

### 修改目标定时任务

通过 `POST /v1/schedules/{scheduleId}/edit` 提交已有版本，例如 `{"expectedVersion":1,"patch":{"state":"paused"}}`。可修改指令 `instruction`、触发规则 `rule`、时区 `timezone` 和状态 `state`（启用或暂停）。保存保留原投递目标，不会立即执行。若返回通知警告，修改已经保存，请勿重复提交。

单独修改时区也会通知主聊和所属目标会话。预览、未改变任何值或提交被拒绝时不会发送通知。

要预览北京时间每天 11:30 和 18:15 的执行时间，向同一地址提交以下请求。

```json
{
  "expectedVersion": 1,
  "preview": {
    "rule": {
      "kind": "cron",
      "expression": "30 11 * * *",
      "additionalExpressions": ["15 18 * * *"]
    },
    "timezone": "Asia/Shanghai"
  }
}
```

预览返回 `upcoming`，包含最多三个 UTC 时间，不写入任务或会话。保存时将 `preview` 改成 `patch`。二者不能同时提交。`additionalExpressions` 可选，最多 59 条，与主表达式合并，同一时刻只触发一次。

## 切换旁聊 Runtime

旁聊空闲时，从 `ChatSnapshot.sidechatRuntimeIds` 选择配置，向 `POST /v1/chat/conversations/{conversationId}/runtime` 发送请求，例如 `{"profileId":"pi","model":{"id":"example"}}`。没有该列表时请保留当前配置。有未结束的轮次时无法切换。

切换会保留会话 ID 和已保存的消息。如果最近的原生会话使用了其他配置或驱动，下一轮会新建原生会话，并附上最近最多 36,000 个字符的聊天记录。记录更长时，Runtime 还会在其数据目录下提供只读快照，最多保留最近 1,000,000 个字符。在其他配置上运行一轮后再切回，也会新建原生会话。

当会话跨越多个 Runtime 时，单个原生会话无法核对完整记录，因此无法使用原生复制和分支操作。

## 管理独立的 Linux Runtime

本机使用时保留默认回环监听。独立部署时，可信私网可设置 `HH_GATEWAY_EXPOSURE=lan`，HTTPS 反向代理后可用 `trusted-proxy`。用 `HH_PUBLIC_URL` 指定完整源地址，并提供至少 32 个字符的随机管理员密钥。详见 [Linux 部署指南](https://github.com/hi-harness/hi-harness/tree/main/deploy/linux-sandbox)。

如需出站代理，在启动 Compose 前设置以下变量。多实例示例同样适用，未配置时默认直连。

```sh
export HTTP_PROXY=http://proxy.example.com:3128
export HTTPS_PROXY=http://proxy.example.com:3128
export NO_PROXY=api.example.com
```

也支持小写变量，代理地址优先取大写。只设置一个地址时，HTTP 和 HTTPS 共用该地址。也可用 `HH_OUTBOUND_PROXY` 指定默认代理，设为 `off` 或 `none` 可关闭代理。启动脚本合并大小写两份绕过列表，始终让健康检查和登录回调直连回环地址。配置代理后，Runtime 的 fetch 会启用 Node 环境变量代理。修改后请重建容器。工具能读取这些变量，请勿在共享配置中写入凭据。

从 `GET /v1/status` 读取 `codexBrowserAuth` 能力。管理员向 `POST /v1/harness-installations/codex/oauth` 提交 `start`，在浏览器授权后用同一 flowId 和授权码或完整回调地址提交 `complete`，或用 `cancel` 取消。设备会话和 Direct 连接不能管理主机。

显示登录或注销入口前，请检查所选配置的 `browserAuthSupported`。复用宿主登录时，远端不能修改宿主账号或其快照目录中的账号。远端 Codex 历史默认使用当前配置的主目录，可通过 `codexHistoryHome` 单独指定。

复用宿主登录必须显式指定 `codexHome`。只有开启 `reuseLocalCodexLogin: true` 时才能设置 `localCodexAccountKey`。宿主账号与绑定账号不匹配时，连接会被拒绝。
