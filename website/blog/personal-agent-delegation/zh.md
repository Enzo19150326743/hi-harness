<style>
.blog-page .blog-article h1 { word-break: keep-all; text-wrap: wrap; overflow-wrap: anywhere; font-size: clamp(1.45rem, 9vw, 3rem); line-height: 1.22; }
.routing-comparison { table-layout: fixed; font-size: .89em; line-height: 1.55; }
.blog-prose .routing-comparison :is(th, td) { vertical-align: top; padding: .65rem .48rem; }
@media (max-width: 719px) {
  .routing-comparison, .routing-comparison tbody, .routing-comparison tr { display: block; }
  .routing-comparison thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .blog-prose .routing-comparison tbody th { display: block; background: var(--surface); font-size: 1.12em; margin-top: 1.3em; }
  .blog-prose .routing-comparison td { display: grid; grid-template-columns: 30% 1fr; gap: .7rem; }
  .routing-comparison td::before { content: attr(data-label); color: var(--soft); font-weight: 550; }
}
</style>

![Personal Agent 如何持续跟进？](/assets/blog/personal-agent-delegation/cover-zh.png)

Personal Agent 的使用方式正在从单轮问答扩展到跨时间的任务跟进。

用户可能同时委托 Agent 跟进项目进度、处理邮件、准备会议材料或提醒个人事项。这些任务会持续产生消息和状态变化，系统需要判断哪些信息与已有目标相关、是否需要执行，以及何时通知用户。

因此，长期任务管理的关键不只是模型能力，还包括事件筛选、目标路由和执行调度。

本文将从现有产品的消息分发方式出发，分析 Goal Session 的工作机制，并进一步讨论其设计中需要解决的几个核心问题。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-001.png"><img src="/assets/blog/personal-agent-delegation/zh-001.png" alt="Agent 从“答完就散”变成“常驻在线”，瓶颈从模型挪到了中间" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图01 · Agent 从“答完就散”变成“常驻在线”，瓶颈从模型挪到了中间</figcaption></figure>

到了 2026 年下半年，从 Meta Muse、OpenAI Dots、Grok Bot，到豆包小豆、Today AI、蚂蚁灵光，再到开源的 DeepSeek Super-agent、Linger、nanoMuse，主流 Personal Agent 都在往同一件事上走：从一问一答走向长期委托，替人“长期盯着”，把没完的事接着往下推。

“帮你长期盯着”的需求是存在的。市场机构 Sensor Tower 的数据是，Meta Muse 上线 40 天，美国下载量突破一千万<sup><a href="https://techcrunch.com/2026/10/20/metas-muse-hits-10m-u-s-downloads-in-40-days-a-milestone-reached-by-only-11-other-apps/">[1]</a></sup>。

但留存的问题显著。Siana Marketing 的用户面板研究显示，第 30 天还留下来的新用户只有 17.1%<sup><a href="https://www.sianamarketing.com/resources/meta-muse-usage-statistics">[2]</a></sup>。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-002.png"><img src="/assets/blog/personal-agent-delegation/zh-002.png" alt="每 100 个 Muse 新用户，第 30 天还剩约 17 个" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图02 · 每 100 个 Muse 新用户，第 30 天还剩约 17 个</figcaption></figure>

模型已经会写代码、读邮件、操作浏览器，“长期盯着”为什么还是不好用？很多团队的第一反应是接更多 App、换更强的记忆检索、上多 Agent 协作。这些都对，但都没碰到真正卡住的地方。

Agent 常驻在线之后，消息、邮件、日程和状态变化不停地涌进来，而人的注意力和模型的上下文窗口一样，是稀缺的槽位。瓶颈从模型挪到了中间：谁来消费这些信息。

要把源源不断的信息流，变成有限的、对人有价值的推进动作，系统中间必须有一个稳定的消费容器。今天各家产品不约而同选中的那个容器，就是 Goal（长期目标）。

下文分三步：先看现在各家是怎么分发消息的，再把其中一种做法（Goal 会话）的工作方式讲清楚，最后拆解这种做法必须回答的四个问题。

## 1 现在各家是怎么分发消息的

对比这些产品，差异集中在拿什么对象当信息消费的最小单元。消息进来之后先到哪里、由谁判断、交给谁执行，这三件事决定了做法的差别。

### 1.1 工单直通型：DeepSeek Super-agent

DeepSeek Harness 团队开源的 Super-agent 是一个研究原型<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup><sup><a href="https://github.com/deepseek-ai/dsh-superagent-prototype">[4]</a></sup>。它没有引入模糊的“人生目标”，用的是研发最熟悉的 Ticket（工单）和 Thread（事件线程）。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-003.png"><img src="/assets/blog/personal-agent-delegation/zh-003.png" alt="Super-agent 怎么分发消息：订阅之后，事件直达 Worker" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图03 · Super-agent 怎么分发消息：订阅之后，事件直达 Worker</figcaption></figure>

它的管道分两层。常驻的 Router 只评估和派单，不亲自干活。Worker 接单后在独立环境里执行，每个 Worker 的上下文彼此隔离。

关键设计是订阅直通：某个 Ticket 一旦订阅了一条群聊话题或 PR 线程，首个事件仍由 Router 处理并建立订阅，之后同一 Thread 的消息就绕过 Router，直接送给对应的 Worker。

他们做过一次去掉直通的对照实验。任务完成时间基本不变，Router 要做的决定多了约 30%，读取缓存的 Token 从 2323 万涨到 3177 万，多出约 37%<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup>。直通没有改变速度，省下的是 Router 的推理开销。

它还把 Ticket（工作状态）和 Mandate（授权凭证）拆开，模型只负责提议，能不能做由确定性代码裁决。

这套设计边界干净、噪音低，但有一个隐含前提：工作大多有明确的外部终点，比如 PR 合并了、Bug 修完了。换到个人生活和开放业务里，比如“长期盯着竞品动态”，工单模型就显得太硬。

### 1.2 统一入口型：Meta Muse、OpenAI Dots、小豆、Today AI、灵光

面向大众用户的产品几乎都走这条路。对用户来说始终只有一个助理入口，事情交出去之后，各自的记录、材料和执行上下文在背后分开管。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-004.png"><img src="/assets/blog/personal-agent-delegation/zh-004.png" alt="Muse 怎么分发消息和定时任务" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图04 · Muse 怎么分发消息和定时任务</figcaption></figure>

Muse 的设计则更产品化些。用户默认在主聊里交代事情，复杂话题可以开侧聊，两边的上下文不自动共享，要靠工具互查<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup><sup><a href="https://muse.ai/blog/how-we-designed-muse">[6]</a></sup>。

每个 Goal 有独立的记录：目标描述、当前状态、一条条进展，再加一个工作区目录，放计划、笔记和交付物。从 Muse 导出的数据结构看，每个根 Goal 还可以绑定一个执行 Agent 和一个上下文会话。

但一个 active 的 Goal 不会自己产生下一轮工作<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup>，推进靠定时任务到点：或者派后台 Worker，或者把待办交回主 Agent，结果再投递到主聊或某个侧聊。

Muse 的技能指引里还有一条硬约束：不能对已有目标重跑创建流程，否则一件正在推进的事会被重置回冷启动访谈。建档和跟进，是两件事。

OpenAI Dots 的思路接近<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup><sup><a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt">[8]</a></sup>。主聊负责协调，每项活动有自己的工作会话和执行上下文。触发方式除了定时任务和插件 Webhook，Dot 还能自己决定何时暂停、何时醒来，并在后台用只读工具做主动研究<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup>。

开源的 nanoMuse<sup><a href="https://github.com/nano-muse/nanoMuse">[9]</a></sup>，国内的豆包小豆、蚂蚁灵光、Today AI，也在这一脉。

小豆连上飞书、日历、健康等应用，把飞书文档整理成会前清单，有变化时主动提醒<sup><a href="https://www.doubao.com/xiaodou">[10]</a></sup>；灵光 2.0 在机票订完后持续盯价，降价就提醒<sup><a href="https://www.antgroup.com/news-media/press-releases/1793088000000">[11]</a></sup>；Today AI 先问清你想让它盯什么，再持续跟进<sup><a href="https://www.today.ai">[12]</a></sup>。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-005.png"><img src="/assets/blog/personal-agent-delegation/zh-005.png" alt="统一入口型的五个产品" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图05 · 统一入口型的五个产品</figcaption></figure>

这条路的问题在协调。主聊里同时有多个目标、侧聊和文件，系统得先定位用户指的是哪件事，再给它装上对的背景。

OpenAI 在 GPT-6 Astra 系统卡的 Dots 部分公布过一组数据：在同一个持久环境里，中间穿插的无关任务从 5 个加倍到 10 个时，中等程度越界的被标记比例也从 8.6% 涨到 19.7%<sup><a href="https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots">[13]</a></sup>。越界的例子包括把信息带进无关任务、误改共享文档。

### 1.3 岗位花名册型：Grok Bot、Tobs、Linger

第三条路不做单一主聊，让人养一支专职的 Bot 团队。

Grok Bot 的侧边栏不是聊天记录，而是一张花名册：一个 Primary Bot 当总前台，下面按职责拆出财务 Bot、行程 Bot、调研 Bot。外部消息和定时任务先进 Primary Bot，由它按职责转交；每个 Bot 有自己的上下文，彼此共享一部分记忆和云电脑<sup><a href="https://docs.x.ai/grok-bot">[14]</a></sup>。开源的 Tobs 也是相似的设计<sup><a href="https://github.com/BotHarness/DeepSeekBot">[15]</a></sup>。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-006.png"><img src="/assets/blog/personal-agent-delegation/zh-006.png" alt="Grok Bot 怎么按岗位分发消息" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图06 · Grok Bot 怎么按岗位分发消息</figcaption></figure>

Linger 把“多 Agent + 本地电脑”做成了完全跑在本地的开源版本，多个 Agent 共用一台电脑，用 Personal Wiki（按客户、联系人、项目、主题建实体页）维护跨 Agent 的共享记忆<sup><a href="https://github.com/simplexai-labs/linger">[16]</a></sup>。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-007.jpg"><img src="/assets/blog/personal-agent-delegation/zh-007.jpg" alt="Linger：多个 Agent 共用一台本地电脑" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图07 · Linger：多个 Agent 共用一台本地电脑</figcaption></figure>

岗位花名册的隔离最彻底，财务归财务，行程归行程。局限也来自这里：职责边界全靠人手动切分和维护。多个 Bot 往同一个共享记忆池里写东西又缺少清理时，旧规则和新决定会并排躺着，模型看到哪一条，取决于窗口截断和关键词命中。

### 1.4 Goal 会话型：hi harness

第四种做法把 Goal 和它的会话绑成一对一。hi harness 是 GitHub 上的一个开源项目<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup>，定位是“让你熟悉的 Harness 成为主动工作的个人助手”。hi harness 负责目标、记忆、事件决策和调度，具体工作交给你选的 Harness 执行。1.2.0 [支持七种 Harness](/docs/zh/runtimes.html)，包括 Codex、Claude Code、OpenCode、OpenClaw、Pi、Antigravity 和 DeepSeek Harness。项目提供 macOS 安装包，Windows 版可以从源码构建。

用户在主聊里交代事情，每件长期的事是一个独立的 Goal，有自己的会话、任务、约束和进展记录。

新消息不直接触发执行：先由独立的决策模型结合用户、目标和当前进展做判断，得出立即处理、等待更多信息、只做记录三种结论之一，相关的任务再交给对应的目标会话。

每轮执行时，Harness 拿到的是当前目标、未完成事项和已有进展，从上次停下的地方接着做。它还把“主动工作”和“主动通知”拆成两件事，结果回到目标会话之后，要再过一道审核，才决定要不要打扰人。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-008.png"><img src="/assets/blog/personal-agent-delegation/zh-008.png" alt="hi harness 怎么分发消息" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图08 · hi harness 怎么分发消息</figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-009.png"><img src="/assets/blog/personal-agent-delegation/zh-009.png" alt="hi harness 的目标会话：每个目标一个会话，和主聊并列在左栏" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图09 · hi harness 的目标会话：每个目标一个会话，和主聊并列在左栏</figcaption></figure>

### 1.5 四种路线对比

<div role="region" tabindex="0" aria-label="四种消息分发路线对比" style="overflow-x:auto;max-width:100%;margin:1.4rem 0"><table class="routing-comparison"><thead><tr><th scope="col">路线</th><th scope="col">代表产品</th><th scope="col">消费容器</th><th scope="col">最擅长</th><th scope="col">绕开或暴露的问题</th></tr></thead><tbody><tr><th scope="row">工单直通型</th><td data-label="代表产品">DeepSeek Super-agent</td><td data-label="消费容器">Ticket + Thread 订阅</td><td data-label="最擅长">高噪研发流，严控噪音与权限</td><td data-label="绕开或暴露的问题">依赖外部终点，难承接模糊的长期目标</td></tr><tr><th scope="row">统一入口型</th><td data-label="代表产品">Meta Muse、nanoMuse、OpenAI Dots、小豆、Today AI、灵光</td><td data-label="消费容器">主聊承接，每件事各有记录和执行上下文</td><td data-label="最擅长">上手简单，跨日跟进</td><td data-label="绕开或暴露的问题">协调集中在主聊，穿插任务多时容易越界</td></tr><tr><th scope="row">岗位花名册型</th><td data-label="代表产品">Grok Bot、Tobs、Linger</td><td data-label="消费容器">按岗位切分的 Bot</td><td data-label="最擅长">领域隔离，长程记忆沉淀</td><td data-label="绕开或暴露的问题">边界靠人维护，共享池易堆积矛盾信息</td></tr><tr><th scope="row">Goal 会话型</th><td data-label="代表产品">hi harness</td><td data-label="消费容器">Goal + 一一对应的目标会话</td><td data-label="最擅长">多条长程、开放意图并行</td><td data-label="绕开或暴露的问题">创建、重叠、生命周期、熵增，一个都绕不开</td></tr></tbody></table></div>

前三种路线分别用硬工单、主聊协调、人工分岗位，绕开了一部分复杂度。第四种把 Goal 的会话直接当作分发目标，代价是创建、重叠、生命周期、熵增这四个问题都得正面回答。

## 2 Goal 会话这个容器怎么工作

1.4 节的做法值得单独讲，因为它面对的情形最一般：没有工单那样的明确终点，也不要求用户先想好怎么分岗位。

### 2.1 三种推进引擎

“帮你长期盯着一件事”，听起来像是纯事件驱动。事件驱动只占其中一种。人要盯的事分三种：

- 外部变化触发的：对方回了邮件通知我，PR 有新评论就帮我改代码。这靠事件流和 Webhook。

- 时间刻度驱动的：每周一汇总项目风险，机票降价就告诉我，截止日前两天提醒我。外部系统不会主动推这些，只能靠时钟巡检和轮询。

- 空闲时的主动探索：既没有新事件也没到点。比如 OpenAI Dots 的只读主动研究<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup>，或者后台趁空闲把明天汇报的背景材料先查齐。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-010.png"><img src="/assets/blog/personal-agent-delegation/zh-010.png" alt="三种推进引擎收口到同一个目标容器" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图10 · 三种推进引擎收口到同一个目标容器</figcaption></figure>

### 2.2 过滤、暂存、唤醒

三种引擎面对的是同一道难题：信息是无限的，消费槽是有限的。把所有消息、邮件、定时检查全倒进同一个聊天窗口，上下文很快被占满，模型分不清哪句话对应哪件事。每来一条消息就开一个新会话，上下文又太零散，人得在十几个窗口之间自己切换。

据 DeepSeek 团队观察，一个人通常只能同时跟进 3 到 5 个活跃 Session<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup>。

Goal Session 就是为这道题生的：一个 Goal 对应一个长期存在的会话，用工程的话说，是一个带意图过滤器的有状态消费者（Stateful Consumer）。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-011.png"><img src="/assets/blog/personal-agent-delegation/zh-011.png" alt="Goal Session 把高噪的信息流，过滤成稀缺的注意力" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图11 · Goal Session 把高噪的信息流，过滤成稀缺的注意力</figcaption></figure>

一条外部信息进来，先过便宜的规则过滤，再过判断层。判断层对每个活跃 Goal 给出三种结论之一：

- 丢弃或留档（record）：绝大多数噪音被丢弃；有留存价值的，只做记录，不打扰任何人。

- 暂存（wait）：和某个长期目标相关、但线索还不够，先放进对应 Goal 的收件箱。

- 推进（do）：关键信号凑齐，或者到了推进时机，才唤醒这个 Goal 的执行环境，把攒下的线索合并处理。

最后只在需要人拍板、验收，或者真有新进展时，才向主聊（用户默认对话的那个窗口）发一条简短的汇报。

开源项目 hi harness 的仓库说明里，有两张图画的是同一条管道<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup>。

上面那张讲推进：用户输入、外部事件、定时检查轮流唤醒 Harness，每次执行读写的都是同一份持久的目标状态，进展因此能跨天累积。

下面那张讲判断：来自 Gmail、飞书、钉钉和系统通知的事件先交给独立的决策模型，结合用户、目标和当前进展，得出 do（唤醒会话）、wait（等待更多信息）、record（只做记录）三种结论。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-012.png"><img src="/assets/blog/personal-agent-delegation/zh-012.png" alt="hi harness 仓库里的两张说明图：Goal 的推进，和事件的判断" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图12 · hi harness 仓库里的两张说明图：Goal 的推进，和事件的判断</figcaption></figure>

### 2.3 等待，是成本与时效性的权衡

如果每来一条事件就立刻启动一次 Agent Loop，系统会频繁唤醒和运行 Agent，带来不必要的成本。对不紧急的事件，可以先暂存起来，等到定时批次统一处理；如果期间来了更紧急的事件，也可以提前启动，并一并处理积累的事项。

这意味着 wait 不是单纯地“延后行动”，而是一种调度选择：用可接受的等待时间，换取更少的 Agent Loop 启动次数。等待多久、什么情况需要提前处理，要根据任务的紧急程度来决定。

2026 年 11 月的论文 Prospective Memory for Proactive LLM Agents<sup><a href="https://arxiv.org/abs/2611.05731">[18]</a></sup> 还提示了另一类风险：在部分模型上，接入常规记忆后，表现反而不如不加记忆。

论文观察到的原因是，模型可能把“这条信息和某个记忆有关”误当成“现在就该行动”，从而过早出手。因此，事件调度既要考虑是否值得现在启动，也要判断启动后是否真的应该采取行动。

容器搭好之后，问题就集中到了 Goal 本身：什么时候建、职责重叠怎么办、内部怎么构成、怎么清理。这四件事是长期委托要成立的基础约束，第 3 节逐个分析。

## 3 设计 Goal 机制的四个问题

### 3.1 Goal 什么时候创建，谁来创建

很多团队设计 Goal 时的第一反应，是让 Agent 勤快一点。用户随口说了句“下周帮我看看机票”，Agent 立刻建一个 Goal；从邮件里扫到一封账单，又默默建一个 Goal。用不了两周，用户的 Goal 列表里就躺着三四十个僵尸目标。

目标记录本身几乎不占成本，占成本的是它带来的判断：活跃 Goal 越多，每条新事件要比对的目标就越多，后台可能被唤醒的次数也越多。

这里要分开的是提议权和立项权。

提议权应该完全开放。人可以直接提，Agent 也可以从日常聊天、邮件、会议纪要里发现反复出现的事项，放进草稿提议区。Meta Muse 把这一步叫 Ideas，是给人挑的建议，点了才开始执行，和记录进展的 Goals 是两回事<sup><a href="https://muse.ai/blog/how-we-designed-muse">[6]</a></sup>。

立项权必须收紧，交给人拍板。立项意味着两件事。一是给这个目标分配一个常驻的路由位置，以后每条外部事件都要拿它做比对。二是授予它持续推进的边界和权限。

用户在聊天里说了一句“帮我看着”，只是提出了意图，触发条件和权限要另外确认。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-013.png"><img src="/assets/blog/personal-agent-delegation/zh-013.png" alt="创建闸门：提议权开放，立项权收紧" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图13 · 创建闸门：提议权开放，立项权收紧</figcaption></figure>

判断一件事值不值得建 Goal，过三道检查就够了：

1. 时间跨度：当次对话就能做完的，当普通 Task 执行，不占用常驻的路由判断。

2. 条件完备度：推进它需要的信源、权限、验收标准核实过没有。关键信源都没接通、范围还糊成一团，就停在草稿里补缺口，不要先建一个空壳 Goal 在后台空转。

3. 注意力预算：用户的活跃 Goal 是不是已经太多了。与其静默塞进第 15 个目标，不如直白地问一句：要不要替换掉某个两周没动过的旧目标？

### 3.2 Goal 职责重叠怎么办，需要 MECE 吗

做过咨询或系统建模的人，看到多个 Goal 职责重叠，本能反应是搞 MECE：每个目标的边界切得严丝合缝，一条消息进来只能命中一个 Goal。

在个人助理场景里，输入侧的严格 MECE 既做不到，也没必要。现实世界的事件按事实来源产生，人的 Goal 按结果和关注视角组织。

老板在群里说了一句“原定周五的发版延后到下周三”，这条事实天然同时影响两个 Goal：“Q4 版本交付”要更新里程碑，“个人日程与出差安排”要重排下周三的冲突会议。硬切成互不重叠，反而丢信息。

读侧允许重叠，写侧必须互斥。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-014.png"><img src="/assets/blog/personal-agent-delegation/zh-014.png" alt="读侧允许重叠，写侧与触达侧单点收敛" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图14 · 读侧允许重叠，写侧与触达侧单点收敛</figcaption></figure>

读侧允许并鼓励重叠。原始事件只存一份，路由层可以把它同时投递给多个相关的 Goal Session，各自吸收自己关心的视角，互不干扰。

写侧，也就是外部动作和对人的打扰，必须严格互斥。两个 Goal 可以同时看到发版延后的消息，但不能各自给同事发一封确认邮件，也不能在同一分钟往主聊里弹两条重复提醒。

对外修改必须有唯一 Owner，对人汇报必须经过主聊或收件箱合并。

对人汇报这一侧，hi harness 单独做了一道通知门控<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup>。候选消息先过内容审核，看有没有信息价值、是不是新内容、有没有事实依据；再过投递策略，结合用户当前状态、免打扰时段、冷却间隔和通知预算，决定立即提醒、延后提醒、只在应用内展示，还是压掉不发。

重复、过期或已经处理过的消息，在这一步被拦下。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-015.png"><img src="/assets/blog/personal-agent-delegation/zh-015.png" alt="hi harness 的通知门控" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图15 · hi harness 的通知门控</figcaption></figure>

Harrison Chase 和 Actively AI 合写的《Goal Engineering》<sup><a href="https://www.langchain.com/blog/goal-engineering">[19]</a></sup> 里记了一次踩坑。他们最初按“每个客户”建一个 Goal Agent，看起来是最自然的 MECE 切分，用起来却很别扭。

单个客户 Agent 同一时刻需要审的东西只有寥寥几件，销售只能在各家客户之间来回切换。在一个客户身上学到的东西，也很难传到别的客户。

第二版改成两层：客户上下文这类客观事实，交给后台的上下文收集 Agent 汇总；推进客户的活，交给跨客户工作的 motion，比如外呼、早期推进。一个 motion 里是一堆相似的活，销售可以一起审，一条反馈让整个 motion 受益。

这个例子对个人助理同样成立。Goal 的边界应该按人的审阅和反馈频率来切。共享同一套客观事实的，把事实沉到共享记忆层；Goal 只保留需要独立追踪推进的那一层。

### 3.3 一个 Goal 由什么构成，哪里最容易翻车

落到代码和数据库里，一个 Goal 至少要有四样东西：

- 材料：原始事件证据、轻量待办（Task）、只追加不篡改的进展记录（Progress），以及工作区里的调研笔记和交付物。底层聊天记录不能是唯一账本，否则上下文一压缩、一换模型，整个目标就失忆。

- 边界：目标描述、行为规则和授权范围，再加上类型区分。有终点的结果型（outcome），比如“完成一次发版”；没有终点的持续关注型（ongoing），比如“保持每周运动习惯”。没有边界，Agent 要么越权，要么把持续关注硬算成完成百分比。

- 推力：外部事件、定时时钟、空闲探索，以及每次独立派发的执行器（Run）。Muse 这里有个容易踩的坑：一个 active 的 Goal 不会自己产生下一轮工作<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup>。驱动引擎和目标状态要分开，才能随时暂停定时、单独限速，或者换一个模型跑下一次 Run。

- 终点：验收标准（doneWhen），或者人类的反馈面。没有终点，结果型目标不知道什么时候结束；持续型目标容易为了刷表面指标钻空子，比如为了“消灭所有 Bug”干脆删代码。

这四样东西落到界面上，就是 hi harness 里一个目标的详情：

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-016.png"><img src="/assets/blog/personal-agent-delegation/zh-016.png" alt="hi harness 里一个 Goal 的详情：规则、任务、动态和待确认事项" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图16 · hi harness 里一个 Goal 的详情：规则、任务、动态和待确认事项</figcaption></figure>

生命周期分五个阶段，每个阶段有各自最容易出的错。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-017.png"><img src="/assets/blog/personal-agent-delegation/zh-017.png" alt="Goal 的五个阶段，以及每个阶段最容易翻车的地方" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图17 · Goal 的五个阶段，以及每个阶段最容易翻车的地方</figcaption></figure>

1. 孵化立项：目标定义不完整。边界模糊、信息来源或授权范围尚未明确，就匆忙创建 Goal，后续执行容易依赖模型推测用户意图。

2. 暂存等待：触发条件设置不当。系统可能将信息相关性误判为执行必要性。一个 Active 的 Goal 只表示仍处于跟踪状态，并不意味着 Agent 需要持续运行或消耗 Token。多数时间应处于等待状态。

3. 推进校准：授权范围偏离。随着执行轮次增加以及其他任务穿插，Agent 可能逐渐偏离最初的授权范围。OpenAI 系统卡的数据也反映了这一风险<sup><a href="https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots">[13]</a></sup>。

4. 修订调整：目标变更未同步。用户在对话中调整目标后，原有计划和定时任务未能同步更新，导致新旧要求发生冲突。

5. 归档复用：失效目标未及时归档。任务已经完成，或者用户不再关注时，Goal 仍留在活跃列表中，增加后续路由判断的负担。

### 3.4 熵增、劣化与堆积怎么治理

活跃 Goal 越多，路由和唤醒的开销越大。放任三个月，一个 Personal Agent 会进入恶性循环：

不再活跃的 Goal 越积越多，路由每次要比对的候选目标越来越膨胀，判断变钝，误触发和无关推送变多。用户开始忽略或者静音，系统收不到反馈，越推越偏。

更隐蔽的劣化来自记忆和规则的陈旧。只追加、不清理的池子里，今天刚改的偏好，明天可能因为窗口截断又退回上个月的旧习惯。

清理不能指望用户定期手动删 Goal。系统得自带一套低成本的机制，按成本从低到高有三种手段。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/zh-018.png"><img src="/assets/blog/personal-agent-delegation/zh-018.png" alt="治理熵增的三种手段：自然衰减、夜间蒸馏、显式修订" loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">图18 · 治理熵增的三种手段：自然衰减、夜间蒸馏、显式修订</figcaption></figure>

自然衰减（Decay）：最便宜的一种。一个 Goal 连续多轮推送都被忽略，或者过了截止日毫无进展，系统就不该继续按原频率提醒，而是自动降频，再向用户发一次简短的确认：“这件事似乎告一段落了，要不要先休眠归档？”

归档会把它移出热路由，历史保留，空出来的位置立刻还给其他目标。

夜间蒸馏（Consolidate）：一个 Goal 结束，或者用户反复纠正了某类偏好，这些经验不该烂在单次聊天记录里。

Linger 的 Dreaming 是个可参考的做法：每天夜里回看当天主动发出的提醒和用户的反应，用户对同一类提醒两次表示不用再提醒，当晚就合成一条规则，这一类保持沉默；说“太晚了”，就变成一条带时间窗口的规则<sup><a href="https://github.com/simplexai-labs/linger">[16]</a></sup>。沉淀成规则、Skill 或共享 Wiki 之后，新 Goal 就能直接用上旧经验。

显式修订（Re-scope / Split / Merge）：现实情况大变、原计划不再适用时，系统不能悄悄改写目标定义，而应该明确提出修订提案：拆成两个目标、合并重叠目标，或者切换新版本计划，由人确认后生效。

旧的进展和依据留在只追加的时间线里，随时能追溯“当时为什么这么定”。

## 4 结语

回看 2026 年这波 Personal Agent 浪潮，大家都在比谁的模型更强、谁的云电脑更快、谁接的连接器更多。但是决定用户 30 天后还会不会打开它的，或许不是这些。

模型能力决定 Agent 在你盯着它干活时的上限。

Goal 机制决定你合上电脑之后，它是替你省心的长期搭档，还是一个不断制造噪音的后台弹窗。

## 5 参考资料

1. [Sensor Tower 数据，经 TechCrunch 报道：Meta's Muse hits 10M US downloads in 40 days，2026-10-20](https://techcrunch.com/2026/10/20/metas-muse-hits-10m-u-s-downloads-in-40-days-a-milestone-reached-by-only-11-other-apps/)
2. [Siana Marketing，Muse Usage Statistics: November 2026](https://www.sianamarketing.com/resources/meta-muse-usage-statistics)
3. [DeepSeek Harness 团队，《Super-agent 设计探索：迈向更自主的 Agent 系统》，2026-10-31](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)
4. [DeepSeek Harness 团队，Super-agent 开源原型](https://github.com/deepseek-ai/dsh-superagent-prototype)
5. [CyberGarage，Inside a Persistent AI Agent: Reading MUSE Through Its Harness](https://www.cybergarage.org/blog/muse-persistent-agent-harness)
6. [Mona Sarantakos，Christine Awad（Meta），How We Designed Muse，2026-09-08](https://muse.ai/blog/how-we-designed-muse)
7. [Flavio Copes，A deep dive into OpenAI dots](https://flaviocopes.com/openai-dots/)
8. [OpenAI，Bringing dots to more people in ChatGPT，2026-12-02](https://openai.com/index/bringing-dots-to-more-people-in-chatgpt)
9. [nanoMuse，GitHub 开源项目](https://github.com/nano-muse/nanoMuse)
10. [豆包 · 小豆官方介绍页](https://www.doubao.com/xiaodou)
11. [蚂蚁集团，《灵光 2.0 来了，能管事的“个人 AI 助理”》，2026-10-27](https://www.antgroup.com/news-media/press-releases/1793088000000)
12. [Today AI 官网](https://www.today.ai)
13. [OpenAI，GPT-6 Astra System Card，Dots 部分](https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots)
14. [xAI，Grok Bot 文档](https://docs.x.ai/grok-bot)
15. [Tobs（DeepSeek Bot）](https://github.com/BotHarness/DeepSeekBot)
16. [Linger 文档与源码](https://github.com/simplexai-labs/linger)
17. [hi harness，GitHub 开源项目](https://github.com/hi-harness/hi-harness)
18. [Bei et al.，Prospective Memory for Proactive LLM Agents，arXiv:2611.05731](https://arxiv.org/abs/2611.05731)
19. [Harrison Chase，Mihir Garimella，Anshul Gupta，Goal Engineering，LangChain Blog，2026-11-14](https://www.langchain.com/blog/goal-engineering)
