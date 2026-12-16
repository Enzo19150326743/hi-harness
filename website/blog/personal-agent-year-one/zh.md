![Personal Agent 元年研究笔记](/assets/blog/personal-agent-year-one/cover-zh.jpg)

> 2026 年，从年初的“养虾”热潮到年底各大厂商集体入场，Personal Agent 这一年究竟发展到了什么程度？我们调研了数十款产品，想弄清楚中美厂商分别从哪里入手，做一个好用的个人助手还要解决哪些问题。

2026 年可能是 Personal Agent 真正走向大众的一年，可称之为“Personal Agent 元年”。

年初，OpenClaw 在 GitHub 上迅速走红。一时间，人人都开始了“养虾”。

到了下半年，几乎所有主流 AI 厂商都开始布局 Personal Agent。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/01-timeline.png"><img src="/assets/blog/personal-agent-year-one/01-timeline.png" alt="2026 年产品时间线 · 截至 12 月 3 日" width="1440" height="2765" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">2026 年产品时间线 · 截至 12 月 3 日</figcaption></figure>

为什么会有这种现象？现在的 Agent 还缺什么，才需要提出 Personal Agent 这个概念？

过去几年，Claude Code、Codex 等 Agent 已经展现出很强的任务执行能力，可以独立解决难题。

但在日常工作中，很多事情没法一次做完，往往要跟进几天、几周，甚至几个月。

那么，今天的 Agent 最缺什么能力？

**主动性**，这是今年 Personal Agent 领域一直在探索的事情。

怎么让 Agent 具有主动性呢？我们先从 OpenClaw 说起。

## 01 OpenClaw 的兴起与演进

### 常驻运行

在 OpenClaw 出现之前，我们使用 AI 的方式通常是打开一个应用，发起对话，等待 AI 完成工作。下一次需要 AI 帮忙时，再打开应用。

OpenClaw 让 AI 可以**一直在线**。

它的核心组件是 Gateway，一个长期运行的后台服务。用户可以通过 Telegram 等应用向它发送消息，Gateway 收到消息后会找到对应的会话，启动 AI 处理。

即使用户关闭了聊天界面，Gateway 也可以继续运行。

年初的 OpenClaw 使用了 Pi 的 AgentSession 作为执行核心。Pi 已经具备了调用模型、使用工具和管理执行过程的能力，OpenClaw 在此基础上建设个人助手所需的其他功能。<sup>[<a href="https://github.com/openclaw/openclaw/tree/77e703c69b07a236c2f0962bd195e03aae1b8da0">1</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/02-openclaw.png"><img src="/assets/blog/personal-agent-year-one/02-openclaw.png" alt="OpenClaw 早期运行架构" width="1440" height="778" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">OpenClaw 早期运行架构</figcaption></figure>

OpenClaw 中有一个很重要的设计：**Heartbeat（心跳机制）**。

用户可以在 HEARTBEAT.md 文件中写下希望 AI 定期关注的事情。例如：

> 检查邮箱里有没有需要回复的邮件。
>
> 查看接下来有没有需要提前准备的会议。
>
> 关注某个项目的最新进展。

OpenClaw 会定期唤醒 AI，让它根据这些要求检查当前的情况。

对于每天早上生成一份新闻简报这样的需求，OpenClaw 还提供了 **Cron 定时任务**。

Heartbeat 的出现，让用户可以把一些需要长期关注的事情交给 AI。即使用户没有发来新的消息，AI 也有机会主动开展工作。

### OpenClaw 生态

早期的 OpenClaw 有一定的使用门槛。用户需要安装软件、配置模型、接入消息渠道，还需要准备一台能够长期运行的设备。

这些问题很快催生了一批衍生产品。

Kimi Claw、DuClaw、MaxClaw 提供了云端托管服务，用户可以直接获得一个运行在云端的 OpenClaw 实例。

AutoClaw 将 OpenClaw 封装成桌面应用，QClaw 则尝试通过微信连接用户的个人电脑。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/03-ecosystem.png"><img src="/assets/blog/personal-agent-year-one/03-ecosystem.png" alt="OpenClaw 衍生产品的入口" width="1440" height="862" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">OpenClaw 衍生产品的入口</figcaption></figure>

这一阶段的产品大多沿用了 OpenClaw 的核心架构，主要在安装部署和使用体验上做改进。

到了下半年，部分产品开始调整方向。腾讯 QClaw 逐步向 WorkBuddy 迁移，小米 miclaw 在 9 月结束了测试服务。

OpenClaw 自身也开始进入企业场景。

9 月，微软推出 Copilot Autopilot，OpenClaw 团队随后确认该产品建立在 OpenClaw 之上，微软也开始向上游项目贡献代码。<sup>[<a href="https://openclaw.ai/blog/microsoft-autopilot-openclaw/">2</a>]</sup>

## 02 Personal Agent 的产品版图

到了下半年，Personal Agent 逐渐走出了 OpenClaw 的产品形态。各家厂商开始结合自己的技术积累和应用生态，探索 AI 参与个人工作与生活的方式。

微软给助手分配独立的企业邮箱，微信让用户在浏览内容时直接唤起助手，接着使用小程序里的服务。<sup>[<a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">13</a>, <a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">21</a>, <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">22</a>]</sup> 这两种做法的差别，在于助手从哪里开始接手工作。

### 2.1 美国 AI 厂商

在我们调研的美国产品中，有几家厂商先给 AI 准备了独立的工作环境，让它在用户离线后继续工作。

- **OpenAI dots** 为每个 dot 分配独立的云电脑和记忆，用户可以创建多个 dot，分别负责不同的事务。<sup>[<a href="https://openai.com/index/introducing-dots/">5</a>]</sup>
- **Meta Muse** 同样采用独立的云端环境，并为 AI 长期访问个人应用设计了专门的安全机制。<sup>[<a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">8</a>]</sup>
- **Anthropic Claude Duet** 更强调主动发现问题，会定期检查用户授权的账户，提前准备可能需要的材料。<sup>[<a href="https://claude.com/resources/articles/claude-duet">7</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/04-dots.png"><img src="/assets/blog/personal-agent-year-one/04-dots.png" alt="dots 跟进配送延误" width="1920" height="1080" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">dots 跟进配送延误<sup>[<a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/">6</a>]</sup></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/05-duet.png"><img src="/assets/blog/personal-agent-year-one/05-duet.png" alt="Duet 准备待发邮件" width="1920" height="1080" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Duet 准备待发邮件</figcaption></figure>

一些产品还开始为 AI 建立**独立的身份**。

微软的 Copilot Autopilot 面向企业场景，为 AI 分配独立的组织身份、邮箱和工作空间，由企业管理其资源访问权限。<sup>[<a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">13</a>]</sup>

类似的思路也出现在 Manus Cue 上。它可以直接与外部人员交流。例如，用户让 Cue 联系酒店，酒店工作人员之后可以继续与 Cue 沟通，无需用户在双方之间转发消息。<sup>[<a href="https://www.manus.im/blog/introducing-manus-2-0">10</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/06-cue.jpg"><img src="/assets/blog/personal-agent-year-one/06-cue.jpg" alt="Cue 致电酒店询价" width="1287" height="2796" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Cue 致电酒店询价<sup>[<a href="https://apps.apple.com/us/app/cue-by-manus/id6808613358">11</a>]</sup></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/07-autopilot.png"><img src="/assets/blog/personal-agent-year-one/07-autopilot.png" alt="Autopilot 调整会议时间" width="3000" height="1964" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Autopilot 调整会议时间<sup>[<a href="https://www.microsoft.com/en-us/copilot/features/autopilot">15</a>]</sup></figcaption></figure>

此外，Grok Bot 支持复制和分享已经配置好的助手。其他用户可以复用一套角色设定、Skills 和定时任务，原用户的个人记忆和历史记录不会被默认复制。<sup>[<a href="https://docs.grok.com/grok-bot/bots">12</a>]</sup>

Google Gemini Spark 复用了已有的 Antigravity Harness。

Perplexity Personal Computer 则将用户自己的电脑接入 AI 的执行环境，11 月进一步推出了支持在部分 Mac 上完全本地运行的版本。<sup>[<a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">16</a>, <a href="https://www.perplexity.ai/personal-computer">17</a>]</sup>

### 2.2 中国 AI 厂商

中国的个人助手有一个现成的起点。购物、出行、社交和办公等日常活动，已经有了相当成熟的数字化服务。

今年出现的 Personal Agent 产品，开始尝试将这些服务交给 AI 使用。

- **字节小豆** 可以连接飞书，主动发现工作中需要关注的事项，也可以利用抖音等平台的信息完成研究工作。<sup>[<a href="https://apps.apple.com/cn/app/id6815582077">19</a>]</sup>
- **阿里千问 Go** 可以通过云手机、云电脑使用已有的应用和服务。<sup>[<a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup>
- **微信小微** 依托微信的内容与小程序生态，用户可以在浏览内容时直接唤起 AI，继续查询信息或使用相关服务。<sup>[<a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">21</a>, <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">22</a>]</sup>
- **蚂蚁灵光 2.0** 支持持续关注订单、账目等信息，用户可以在预订酒店后让 AI 继续跟踪价格变化。<sup>[<a href="https://www.antgroup.com/en/news-media/press-releases/1793066400000">23</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/08-xiaodou-qianwen.png"><img src="/assets/blog/personal-agent-year-one/08-xiaodou-qianwen.png" alt="小豆推荐资料，千问 Go 制作看板" width="2026" height="1950" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">小豆推荐资料，千问 Go 制作看板<sup>[<a href="https://apps.apple.com/cn/app/id6815582077">19</a>, <a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/09-lingguang.png"><img src="/assets/blog/personal-agent-year-one/09-lingguang.png" alt="灵光持续跟踪价格" width="1040" height="1854" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">灵光持续跟踪价格<sup>[<a href="https://apps.apple.com/cn/app/id6751496092">24</a>]</sup></figcaption></figure>

小豆和千问 Go 还提供了一项很实用的能力：**代打电话**。对于没有开放 API 的餐厅、酒店和其他线下商家，AI 可以直接通过电话获取信息。<sup>[<a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">18</a>]</sup>

另一批产品来自办公软件和开发者工具。

腾讯 WorkBuddy 支持本地和云端任务。<sup>[<a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">25</a>]</sup> 阿里的 QBot 和字节的 TRAE 宝，则在原有 Coding Agent 产品的基础上，进一步提供个人助理和后台任务管理能力。

Coding Agent 已经能够熟练地处理文件、使用工具和生成交付物，这些能力同样适用于大量日常办公事务。

这两条路也有交集。千问 Go 会用云电脑操作现有应用，Perplexity 则支持在用户自己的 Mac 上运行。<sup>[<a href="https://www.perplexity.ai/personal-computer">17</a>, <a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup> 个人助手在哪里运行，用户又从哪里把事情交给它，是两个可以分开考虑的问题。

### 2.3 手机厂商

手机厂商在 Personal Agent 领域拥有两个独特的优势：能够**通过操作系统感知用户的日常活动**，也能够直接调用系统和应用提供的功能。

目前各家厂商已经推出了不少相关能力：

- 华为小艺支持根据时间、地点等条件自动执行任务。<sup>[<a href="https://consumer.huawei.com/cn/support/content/zh-cn16071005/">26</a>]</sup>
- OPPO 小布可以整理待办事项，并在适当的时候提醒用户。<sup>[<a href="https://www.coloros.com/version/coloros17/">27</a>]</sup>
- 荣耀 YOYO 可以代接电话，提取通话中的待办事项。<sup>[<a href="https://www.honor.com/cn/magic-os/">32</a>]</sup>
- 小米超级小爱和 vivo 蓝心小 V 支持跨设备查找文件。<sup>[<a href="https://hyperos.mi.com/">30</a>, <a href="https://m.vivo.com.cn/originos">33</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/10-xiaoyi-xiaobu.png"><img src="/assets/blog/personal-agent-year-one/10-xiaoyi-xiaobu.png" alt="小艺设置自动任务，小布汇总待办" width="1672" height="2063" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">小艺设置自动任务，小布汇总待办</figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/11-yoyo-vivo.png"><img src="/assets/blog/personal-agent-year-one/11-yoyo-vivo.png" alt="YOYO 代接来电，小 V 跨端找文件" width="1593" height="1630" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">YOYO 代接来电，小 V 跨端找文件<sup>[<a href="https://www.honor.com/cn/magic-os/">32</a>, <a href="https://m.vivo.com.cn/originos">33</a>]</sup></figcaption></figure>

在技术架构上，手机厂商的两项探索尤其值得关注。

Apple 通过 App Intents 和 AppEntity，让应用直接向 AI 提供**结构化的数据和操作接口**，减少对模拟屏幕点击的依赖。<sup>[<a href="https://developer.apple.com/videos/play/wwdc2026/240/">28</a>]</sup>

vivo 则公布了一套端云协同架构。

端侧模型 BlueLM-Nano 负责日常感知和个人记忆，复杂任务交给云端模型，系统功能通过蓝心 Harness 提供给 AI 使用。<sup>[<a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">31</a>]</sup>

手机厂商的这些探索，为 Personal Agent 提供了新的信息来源和执行方式。随着端侧模型的发展，部分需要长期运行的 AI 能力也有机会直接在个人设备上实现。

### 2.4 开源项目与创业公司

开源社区在今年出现了不少值得研究的 Personal Agent 项目。我们可以直接阅读它们的源码，了解一些产品功能背后的具体实现。

在执行架构上，这些开源项目更倾向于**接入已有的 Harness**，减少开发个人助手时的重复建设。

1. **Linger** 支持接入 Claude Code、Codex 和 Pi。
2. **nanoMuse** 在桌面端集成了 DeepSeek Harness，重点解决手机与电脑之间的任务协作。
3. **QwenPaw** 也已经提供了 Codex Harness 的适配器。

创业公司中也有一些比较独特的探索。

Poke 以消息作为主要交互入口，用户可以像给朋友发消息一样交代事情。部分 AI 无法完成的现实事务，还可以交给真人处理。<sup>[<a href="https://poke.com/">34</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/12-poke.png"><img src="/assets/blog/personal-agent-year-one/12-poke.png" alt="Poke 提醒签署合同" width="1206" height="2622" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Poke 提醒签署合同</figcaption></figure>

Tab 专注于电话、预订等现实事务。它尤其关注 AI 如何确认一项操作已经成功。例如，酒店改期完成后，AI 需要拿到新的预订确认号，才能向用户报告结果。<sup>[<a href="https://tab.bot/">35</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/13-tab.png"><img src="/assets/blog/personal-agent-year-one/13-tab.png" alt="Tab 回报酒店改期结果" width="1572" height="3408" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Tab 回报酒店改期结果</figcaption></figure>

目前，Personal Agent 还没有形成统一的产品形态。但在研究这些产品的过程中，我们发现很多团队正在解决相似的问题。

AI 怎样知道自己该工作了？一项需要持续几周的工作应该如何管理？

每天接触大量个人信息后，AI 怎样记住真正有用的内容？

接下来，我们结合具体的技术实现，讨论这些问题。

## 03 Personal Agent 的核心技术

### 3.1 事件感知与主动决策

让 AI 主动工作，首先需要解决三个问题：

- **什么时候启动 AI**？ 每收到一条消息就调用模型，成本显然太高。
- **什么事情值得处理**？ AI 需要了解用户正在做什么，否则很容易产生错误判断。
- **什么时候通知用户**？ AI 可以在后台做很多事情，但用户不希望一直被打扰。

OpenClaw 年初采用的 Heartbeat 机制，给 AI 提供了定期检查外部信息的机会。除此之外，系统还可以订阅外部事件，或者按照用户指定的时间启动任务。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/14-triggers.png"><img src="/assets/blog/personal-agent-year-one/14-triggers.png" alt="三种工作启动方式" width="1440" height="634" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">三种工作启动方式</figcaption></figure>

随着接入的应用越来越多，事件的处理成本也在增加。

Linger 在这里有一个不错的设计：**事件聚合**。系统先收集一段时间内的消息，再交给 AI 统一处理。

例如，项目群里正在讨论上线延期，AI 可以结合几十条消息了解最终的讨论结果，避免逐条分析尚未形成结论的信息。

Linger 还允许通过程序控制事件的投递时间。夜间收到的普通事件可以留到第二天处理。

如果一场原定在静默时段内开始的非全天会议临时取消，系统可以跳过夜间延期，继续检查投递条件。<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/teamhub/internal/proactive/event.go#L118">40</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/15-quiet-hours.png"><img src="/assets/blog/personal-agent-year-one/15-quiet-hours.png" alt="Linger 的夜间静默规则" width="1440" height="790" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Linger 的夜间静默规则</figcaption></figure>

OpenClaw 年底引入的有状态触发器也体现了类似的思路：先通过程序检查外部状态是否发生变化，满足条件后再调用模型。

程序能够完成的判断，可以尽量放在模型执行之前。

至于什么事情值得 AI 介入，目前还没有特别成熟的解决方案。

一位小豆的测试者分享过这样一次经历：

刚刚连接飞书，小豆就主动提醒他，某个项目还有五处配图需要补充，甚至准确指出了文档中的具体位置。

**但这个项目其实早就结束了**。<sup>[<a href="https://original.ifeng.com/c/8yLT38Uc7Ug">38</a>]</sup>

这个案例说明，主动决策高度依赖 AI 对用户当前工作状态的理解。

Linger 在处理新事件时，会同时向助手提供尚未完成的事项和用户的提醒规则，帮助 AI 判断新信息是否值得关注。<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/agent-features/proactive/judge.ts#L27">41</a>]</sup>

此外，**处理信息和通知用户也可以分开**。AI 发现项目进度发生变化后，可以先更新自己掌握的信息。如果变化会影响用户接下来的工作安排，再主动提醒。

一个好的 Personal Agent 应该能够频繁地在后台工作，同时保持较低的通知频率。

### 3.2 长期目标与任务管理

Personal Agent 经常需要处理一些无法在一次对话中完成的事情，例如持续跟进项目进展、关注商品价格，或者完成一项耗时较长的研究工作。

这里有两个比较重要的技术问题：如何让一件事情跨越多次模型执行持续推进，以及如何在后台工作时保持正常的用户交互。

Hermes Agent 为此设计了独立的 Goal 机制。系统会保存目标内容、完成状态和执行预算。

在目标仍然活跃、没有处于等待状态时，系统会在回合结束后检查目标进展，决定是否继续工作。<sup>[<a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/hermes_cli/goals.py#L622">42</a>]</sup>

源码中有一个值得注意的细节：当用户恢复一个暂停的 Goal 时，Hermes 除了修改目标状态，还需要向输入队列投递一条继续工作的指令（Continuation）。<sup>[<a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/gateway/run_goals.py#L346">43</a>]</sup>

保存目标相对容易，真正让一个尚未完成的目标持续得到执行，需要系统提供**额外的调度能力**。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/16-goals.png"><img src="/assets/blog/personal-agent-year-one/16-goals.png" alt="Session、Task 与 Goal" width="1440" height="821" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Session、Task 与 Goal</figcaption></figure>

在并行工作方面，Linger 采用了**前后台分离**的设计。

与用户交流的前台助手称为 Meta，具体的工作可以交给后台的 AlterEgo。

即使后台同时进行多项调研，用户也可以继续与 Meta 对话。目前 Linger 支持每个 Agent 同时运行最多十个后台任务。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/17-delegation.png"><img src="/assets/blog/personal-agent-year-one/17-delegation.png" alt="Linger 的前后台任务分派" width="1440" height="1048" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Linger 的前后台任务分派</figcaption></figure>

Linger 没有让后台任务直接继承前台的全部聊天记录。Meta 会生成一份任务说明（Brief），每个后台任务使用独立的会话和工作目录。

不同任务之间可以通过文件共享工作成果。

另一个不错的设计是对 **Task 和 Attempt** 的区分。

例如，今天 AI 帮你完成了一份调研报告，明天你又要求补充几个案例。这仍然是同一个 Task，但会产生一次新的 Attempt。此前的工作成果可以继续使用。<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/docs/task-delegation.md#L39">44</a>]</sup>

对于 Personal Agent 来说，一项工作的生命周期往往比一次模型执行长得多。将目标、任务和执行分别管理，可以更好地支持长期委托、任务续接和并行工作。

### 3.3 长期记忆

Personal Agent 的记忆存在一个比较特殊的问题：**信息会过期**。

用户的饮食偏好可能几年都不会改变，但一个项目的进展可能在下一封邮件到来时就已经发生变化。

OpenClaw 采用文件化记忆，用户可以直接查看和修改 AI 记住的内容。这种方案比较透明，但随着记忆不断积累，系统还需要处理过时信息和相互矛盾的记录。

Lindy 将记忆维护设计成了一项**独立的后台工作**。

在其 Teammate 产品中，Memory Agent 每 12 小时分别整理个人与团队记忆。更新完成后，程序还会检查文件大小，以及这些文件能否通过索引被找到。<sup>[<a href="https://www.lindy.ai/engineering/memory-agent">46</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/18-lindy.png"><img src="/assets/blog/personal-agent-year-one/18-lindy.png" alt="Lindy 的记忆整理周期" width="1440" height="830" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Lindy 的记忆整理周期</figcaption></figure>

这些程序检查可以保证记忆文件的结构和可访问性，但无法保证记忆内容本身的正确性。

Linger 的 Dreaming 机制还涉及行为规则的维护。例如，用户多次拒绝某一类主动提醒，系统可以将这些反馈沉淀为未来的提醒规则。

这种设计让记忆直接影响 AI 之后的工作方式。

除了个人信息，AI 自身的执行经验也值得长期保存。

Hermes Agent 支持将任务中积累的操作方法**沉淀为 Skills**。如果 AI 已经摸索出使用某个内部系统的方法，后续执行类似任务时，就有机会直接复用这些经验。<sup>[<a href="https://hermes-agent.nousresearch.com/docs/user-guide/features/skills">47</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/19-skills.png"><img src="/assets/blog/personal-agent-year-one/19-skills.png" alt="Hermes 将经验存成 Skill" width="1440" height="504" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Hermes 将经验存成 Skill</figcaption></figure>

个人记忆需要跟随用户的实际情况不断更新，执行经验则可以逐渐积累。一个长期使用的 Personal Agent，应该既越来越了解用户，也越来越熟悉用户的工作。

### 3.4 执行环境与工具接入

Personal Agent 的执行环境存在一个天然的矛盾：云端适合长期运行，而**大量个人文件、应用和登录状态都在用户自己的设备上**。

dots 和 Muse 为 AI 提供独立的云端环境。Linger 则可以直接利用用户电脑上已有的文件和工具。

WorkBuddy 同时支持本地和云端任务。

其产品文档明确指出，云端定时任务不需要电脑保持在线，但无法直接读取本机目录。<sup>[<a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">25</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/20-environments.png"><img src="/assets/blog/personal-agent-year-one/20-environments.png" alt="本地与云端的资源边界" width="1440" height="842" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">本地与云端的资源边界</figcaption></figure>

Perplexity 在今年进一步扩展了本地执行能力。

早期的 Personal Computer 主要通过云端编排使用本机资源，11 月推出的 Local 模式则支持在符合条件的 Mac 上运行模型、Harness 和具体任务。<sup>[<a href="https://www.perplexity.ai/personal-computer">17</a>]</sup>

手机厂商还在探索另一种端云分工。

vivo 将持续感知和个人记忆交给端侧模型 BlueLM-Nano，较复杂的任务则交给云端模型处理。<sup>[<a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">31</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/21-vivo.png"><img src="/assets/blog/personal-agent-year-one/21-vivo.png" alt="vivo 的端云分工" width="1440" height="812" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">vivo 的端云分工</figcaption></figure>

端侧模型不一定需要具备很强的任务执行能力。它可以承担大量日常的信息处理工作，从而减少频繁调用云端大模型的成本。

另一个值得关注的问题是，**应用如何向 AI 提供操作能力**。

Apple 的 App Intents 和 AppEntity 允许应用直接向系统提供结构化的数据和操作接口。AI 可以通过这些接口使用应用功能，减少对模拟屏幕点击的依赖。<sup>[<a href="https://developer.apple.com/videos/play/wwdc2026/240/">28</a>]</sup>

对于尚未开放 API 的现实服务，电话也是一种有效的工具。小豆和千问 Go 已经能够代替用户致电餐厅，询问等位情况并返回通话结果。<sup>[<a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">18</a>]</sup>

Personal Agent 的能力很大程度上取决于它能够访问哪些资源。随着端云协同和应用接口逐渐成熟，AI 可以使用的工作环境也会越来越丰富。

### 3.5 安全与执行可靠性

当 AI 开始长期访问用户的个人应用，并能够自主执行外部操作时，有三个问题需要特别关注：

- 如何让 AI 使用用户的应用权限，同时避免真实凭据泄露？
- 哪些操作可以由 AI 自主完成，哪些需要用户确认？
- 如果执行过程中发生故障，如何知道外部操作是否已经成功？

Meta Muse 在凭据隔离方面有一套很有意思的设计。

AI 的执行环境中只有替代令牌。

当它向外部应用发起请求时，独立的安全组件会检查请求是否符合授权范围，再在网络请求的边界注入真实令牌。<sup>[<a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">8</a>]</sup>

整个过程中，**AI 都不需要接触真实凭据**。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/22-muse.png"><img src="/assets/blog/personal-agent-year-one/22-muse.png" alt="Muse 的凭据隔离" width="1440" height="976" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Muse 的凭据隔离</figcaption></figure>

Muse 还可以对应用返回的敏感内容进行过滤。例如，即使用户授权了邮箱读取权限，系统仍然可以限制 AI 获取邮件中的一次性验证码。

OpenAI dots 则对后台主动研究设置了明确的操作边界。AI 可以读取已授权的信息、更新自己的私有笔记，但在这一阶段不能直接向外部应用写入内容。<sup>[<a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs">48</a>]</sup>

这种设计允许 AI 主动准备工作，同时保留用户对外部操作的控制权。

执行可靠性方面，有一个经典的软件工程问题。

假设 AI 正在替用户预订酒店。提交订单后，网络突然断开，AI 没有收到预订成功的确认。

此时重新提交，可能产生重复订单；直接报告失败，也可能与实际情况不符。

Tab 在浏览器付款结果不确定时，会**禁止自动重复提交**，并要求获得与当前交易匹配的确认信息，才能将购买视为完成。<sup>[<a href="https://tab.bot/security">49</a>]</sup>

Muse 的 Poppy 协议提供了另一种解法：**让商户参与操作去重**。在支持 Operations 扩展的情况下，AI 可以使用原有的审批重新发起请求。如果商户此前已经完成了操作，就返回之前的结果，避免重复执行。<sup>[<a href="https://personalagentprotocol.org/docs/1.0/extensions/operations">50</a>]</sup>

这就是传统软件工程中的幂等性问题。随着 AI 开始参与支付、预订等现实事务，这些过去主要由业务系统解决的问题，也需要纳入 Personal Agent 的设计。

## 04 Personal Agent 与 Harness

回顾今年出现的 Personal Agent 产品，还有一个值得研究的现象：越来越多的产品开始**复用已有的 Harness**。

这里的 Harness，可以简单理解为一套让模型能够实际开展工作的软件。

它负责为模型准备上下文，提供可以使用的工具，并在模型调用工具之后，将执行结果交回模型，让模型继续工作。

Claude Code、Codex、Pi、DeepSeek Harness 都属于这一类软件。

过去几年，大量开发者已经在这些系统中积累了丰富的工程经验。对于 Personal Agent 的开发者来说，可以直接利用这些成熟的执行能力。

目前业界已经出现了几种不同的复用方式。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/23-reuse.png"><img src="/assets/blog/personal-agent-year-one/23-reuse.png" alt="三种 Harness 复用方式" width="1440" height="916" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">三种 Harness 复用方式</figcaption></figure>

### 完整实例托管

Kimi Claw 是一个典型的例子。

用户通过 Kimi 创建一个运行在云端的 OpenClaw 实例。OpenClaw 自身已经具备会话管理、工具调用、记忆和调度能力，Kimi 主要在此基础上提供托管服务和产品入口。

LightVela 与 Hermes Agent 的关系也比较接近这种方式。

对于希望快速构建产品的团队，直接复用一个完整的 Personal Agent 系统，可以省去大量基础能力的建设工作。

当然，产品自身的能力也会在很大程度上受到上游系统架构的影响。

### Harness 集成

nanoMuse 采用了另一种方式。

它在桌面端集成了 DeepSeek Harness，利用 DeepSeek Harness 已有的会话、工具和任务执行能力。

nanoMuse 自己负责设备连接和跨端任务管理。<sup>[<a href="https://github.com/nano-muse/nanoMuse/blob/9567bce8f3de29f041ef6daefab7add012aa7a19/docs/harness.md">51</a>]</sup>

例如，用户在手机上要求 AI 整理电脑中的文件。nanoMuse 需要将任务发送给对应的电脑，再启动电脑上的 DeepSeek Harness。

如果用户稍后通过手机要求继续之前的工作，nanoMuse 还需要找到此前在电脑上使用的原生会话。

这些**跨设备的工作由 nanoMuse 负责**，具体如何调用模型、读取文件和完成任务，则可以交给 DeepSeek Harness。

Google Gemini Spark 也明确采用了已有的 Antigravity Harness。

虽然 Google 尚未公开完整的接入协议，但我们已经可以看到，Personal Agent 与底层执行系统可以分别建设。<sup>[<a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">16</a>]</sup>

### 多 Harness 适配

Linger 支持同时接入 Claude Code、Codex 和 Pi。

用户可以选择自己喜欢的 Harness，Linger 则负责通过对应的接口启动它们。

不过，不同 Harness 的接入方式存在很大的差异。

例如，Codex 通过 app-server 提供创建和恢复原生线程的能力。Pi 则通过自己的进程通信机制管理会话。

为了让上层系统能够使用不同的 Harness，Linger 为它们分别实现了适配器，并提供了一套**公共的执行接口**。<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/executor/provider.ts#L42">52</a>]</sup>

这样，当 Linger 需要启动一个后台任务时，只需要通过公共接口提供任务内容、相关上下文和工作目录。

具体如何与 Claude Code、Codex 或 Pi 通信，由对应的适配器处理。

这种设计可以减少 Personal Agent 对某个具体 Harness 的依赖。

不过，不同 Harness 保存聊天历史和管理工具的方式仍然存在差异。

用户可以选择不同的 Harness 执行新的任务，但要将一个已经运行很久的原生会话完整迁移到另一种 Harness，目前仍然存在困难。

我们在 hi harness 里也做了一些尝试。我们把用户会话抽象为 conversation。

切换 Harness 时，可以把**可见的对话记录**带到新会话里，接着聊。工具状态、审批状态和执行环境不会一起迁移。

这样，大家就可以按需选用自己最熟悉的 Harness，不必绑定到某个 Harness 的某个模型上。

具体实现可以去 [GitHub 看源码](https://github.com/hi-harness/hi-harness)。后续我们还会单独写一篇拆解文章，这里就不展开了。

### Personal Agent 的架构分层

我们可以通过一个具体的场景，理解 Personal Agent 和 Harness 之间可能存在的职责划分。

假设用户正在跟进一个项目，并希望 AI 帮助自己持续关注项目的上线进展。

某天下午，项目群中出现了新的延期消息。

Personal Agent 首先需要接收到这条消息，判断它属于哪个项目，再结合此前的工作记录，了解这次延期会带来什么影响。

如果 AI 判断需要重新整理上线计划，就可以启动 Harness，将项目的相关资料和具体任务交给它。

**Harness 负责阅读资料、分析影响**，并生成新的上线计划。

工作完成后，Personal Agent 还需要保存最新的项目进展，判断原有目标是否需要调整，以及是否有必要立即通知用户。

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/24-responsibilities.png"><img src="/assets/blog/personal-agent-year-one/24-responsibilities.png" alt="个人助手与 Harness 的职责" width="1440" height="1217" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">个人助手与 Harness 的职责</figcaption></figure>

从这个例子可以看出，具体的任务执行只是整个工作过程中的一部分。

Personal Agent 还需要**长期管理用户正在关注的事情**。它需要知道什么时候应该开始工作，应该交给哪个执行环境，以及一次工作结束后还有没有其他事情需要继续处理。

这些能力究竟应该放在哪里，目前还没有统一的答案。

OpenClaw 和 Hermes Agent 在自己的系统中建设了任务执行、调度、长期目标和记忆管理等能力。这种方式可以深入控制整个执行过程，也便于在模型执行过程中实现新的功能。

Linger 和 nanoMuse 则在不同程度上将个人助手能力与底层 Harness 分开。

它们可以利用已有 Harness 的执行能力，将更多研发精力投入到长期事务管理和跨设备协作等问题上。

Macaron 的研究还涉及模型与 Harness 的联合设计。这种方式可以从模型本身入手，进一步探索 Personal Agent 的能力边界。

随着 Harness 逐渐成熟，Personal Agent 有机会成为一个相对独立的软件层。

对于这个软件层来说，**如何组织用户的长期事务**，可能会成为它最主要的技术价值。

## 05 写在最后

年初，人们热衷于给自己的龙虾安装各种 Skills。到了年底，我们已经看到了越来越多能够长期承担个人事务的 AI 产品。

微软的独立邮箱和微信的小程序，解决了助手从哪里接手工作的问题。可要判断一件事什么时候算办完、什么时候应该停下来，助手还需要知道更多。

例如，AI 已经可以阅读大量项目文档，却仍然可能提醒用户处理一个早已结束的项目。

它可以准确地完成一次任务，却未必知道这项工作在未来几天里还需要继续推进。

这些问题很难仅仅通过增加模型能力来解决。

我们还需要研究如何让 AI 持续获得用户的信息，理解用户正在进行的工作，并**随着实际情况的变化更新自己的判断**。

今年的 OpenClaw、Hermes、Linger、Muse 等产品，已经在这些方向上给出了不少具体的技术方案。随着更多开发者进入这个领域，相信我们还会看到更多有价值的探索。

我们也在思考，如何利用已经相当成熟的 Harness，让 AI 更自然地参与用户日常的工作，持续推进那些已经交办的事情。

这也是我们开始构建 hi harness 的出发点。

谢谢阅读。如果这篇文章对你有帮助，欢迎到 GitHub 给 hi harness 点一颗 Star！

[hi harness 官网](https://hi-harness.com/) · [GitHub 仓库](https://github.com/hi-harness/hi-harness)

![小嗨与七种可选的 Harness，包括 Codex、Claude Code、OpenCode、OpenClaw、Pi、Antigravity 和 DeepSeek Harness。](/docs/assets/readme/hero-zh.webp)

## 参考文献

1. <a href="https://github.com/openclaw/openclaw/tree/77e703c69b07a236c2f0962bd195e03aae1b8da0">OpenClaw. openclaw 2026.1.29[CP/OL]. (2026-01-30)[2026-12-03].</a>
2. <a href="https://openclaw.ai/blog/microsoft-autopilot-openclaw/">Graham McBain. Microsoft Autopilot is built on OpenClaw. The contributions go both ways.[EB/OL]. (2026-09-25)[2026-12-03].</a>
3. <a href="https://github.com/openclaw/openclaw/tree/6a27c358fd6ccffdaa274b0760eb99085835b588">OpenClaw. openclaw 2026.12.1[CP/OL]. (2026-12-02)[2026-12-03].</a>
4. <a href="https://github.com/openclaw/openclaw/blob/6a27c358fd6ccffdaa274b0760eb99085835b588/docs/tools/goal.md#L14">OpenClaw. Goal[EB/OL]. (2026-12-02)[2026-12-03].</a>
5. <a href="https://openai.com/index/introducing-dots/">OpenAI. Introducing dots[EB/OL]. (2026-09-29)[2026-12-03].</a>
6. <a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/">OpenAI. Bringing dots to more people in ChatGPT[EB/OL]. (2026-12-02)[2026-12-03].</a>
7. <a href="https://claude.com/resources/articles/claude-duet">Anthropic. Introducing Claude Duet[EB/OL]. (2026-10-21)[2026-12-03].</a>
8. <a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">Tarek Sheasha. How We Built Safety Into Muse[EB/OL]. (2026-09-08)[2026-12-03].</a>
9. <a href="https://apps.apple.com/us/app/muse-from-meta/id6760173601">Meta Platforms, Inc. Muse from Meta[EB/OL]. [2026-12-03].</a>
10. <a href="https://www.manus.im/blog/introducing-manus-2-0">Manus. Introducing Manus 2.0[EB/OL]. (2026-09-28)[2026-12-03].</a>
11. <a href="https://apps.apple.com/us/app/cue-by-manus/id6808613358">BUTTERFLY EFFECT PTE. LTD. Cue: Your Personal AI Agent[EB/OL]. [2026-12-03].</a>
12. <a href="https://docs.grok.com/grok-bot/bots">SpaceXSI. Create and manage Bots[EB/OL]. (2026-11-23)[2026-12-03].</a>
13. <a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">Alex Fleck. Launching the personal agent era: How we’re rolling out Autopilot at Microsoft[EB/OL]. (2026-11-19)[2026-12-03].</a>
14. <a href="https://apps.apple.com/us/app/grok-bot/id6794501026">X Corp. Grok Bot[EB/OL]. [2026-12-03].</a>
15. <a href="https://www.microsoft.com/en-us/copilot/features/autopilot">Microsoft. Microsoft Autopilot | Always-On Personal AI Agent for Work[EB/OL]. [2026-12-03].</a>
16. <a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">Josh Woodward. The Gemini app becomes more agentic, delivering proactive, 24/7 help[EB/OL]. (2026-05-19)[2026-12-03].</a>
17. <a href="https://www.perplexity.ai/personal-computer">Perplexity. Personal Computer for Mac[EB/OL]. [2026-12-03].</a>
18. <a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">李宇彤. “小豆”公测、千问Go对标竞速：实测从“聊天”到“主动办事”，个人AI助理规模化仍存关卡[N/OL]. 每日经济新闻, (2026-11-26)[2026-12-03].</a>
19. <a href="https://apps.apple.com/cn/app/id6815582077">Beijing Chuntian Zhiyun Technology Co., Ltd. 小豆 - 豆包旗下 AI 个人助理[EB/OL]. [2026-12-03].</a>
20. <a href="https://apps.apple.com/cn/app/id6466733523">Shanghai Zhixin Puhui Technology Co., Ltd. 千问 - 阿里AI助手[EB/OL]. [2026-12-03].</a>
21. <a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">騰訊控股有限公司. 刊發定價補充文件（全球中期票據計劃，附件 Weixin，第 108 页）[R/OL]. (2026-10-22)[2026-12-03].</a>
22. <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">深圳市腾讯计算机系统有限公司. 微信隐私保护指引[EB/OL]. (2026-08-17)[2026-12-03].</a>
23. <a href="https://www.antgroup.com/en/news-media/press-releases/1793066400000">Ant Group. Ant Group Upgrades LingGuang to 2.0, Turning Its AI Assistant into a Proactive Personal Agent[EB/OL]. (2026-10-27)[2026-12-03].</a>
24. <a href="https://apps.apple.com/cn/app/id6751496092">Alipay (Hangzhou) Technology Co., Ltd. 灵光-能管事的个人助理[EB/OL]. [2026-12-03].</a>
25. <a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">腾讯 WorkBuddy. 定时任务[EB/OL]. (2026-12-03)[2026-12-03].</a>
26. <a href="https://consumer.huawei.com/cn/support/content/zh-cn16071005/">华为消费者业务. 自动任务功能介绍[EB/OL]. [2026-12-03].</a>
27. <a href="https://www.coloros.com/version/coloros17/">OPPO. ColorOS 17 超流畅 更懂你[EB/OL]. [2026-12-03].</a>
28. <a href="https://developer.apple.com/videos/play/wwdc2026/240/">Dan Niemeyer. Build intelligent Siri experiences with App Schemas[EB/OL]. (2026-06-08)[2026-12-03].</a>
29. <a href="https://www.apple.com/newsroom/2026/09/siri-ai-a-profoundly-more-capable-and-personal-assistant-is-here/">Apple. Siri AI, a profoundly more capable and personal assistant powered by the next generation of Apple Intelligence, is here[EB/OL]. (2026-09-14)[2026-12-03].</a>
30. <a href="https://hyperos.mi.com/">小米. 小米澎湃OS 4｜Xiaomi HyperOS 4[EB/OL]. [2026-12-03].</a>
31. <a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">vivo. vivo AI战略再进阶 原系统7与蓝河操作系统4全面升级[EB/OL]. (2026-09-16)[2026-12-03].</a>
32. <a href="https://www.honor.com/cn/magic-os/">荣耀. 荣耀MagicOS 11 - 新一代YOYO，主动服务，自动执行，生活全无忧[EB/OL]. [2026-12-03].</a>
33. <a href="https://m.vivo.com.cn/originos">vivo. OriginOS[EB/OL]. [2026-12-03].</a>
34. <a href="https://poke.com/">Poke. Poke – Chat with Poke[EB/OL]. [2026-12-03].</a>
35. <a href="https://tab.bot/">Terrasoft, Inc. Tab | Meet your assistant in Messages[EB/OL]. [2026-12-03].</a>
36. <a href="https://apps.apple.com/us/app/omi-smart-meeting-notes/id6502156163">Based Hardware. Omi - Smart Meeting Notes[EB/OL]. [2026-12-03].</a>
37. <a href="https://docs.lindy.ai/teammate/memory">Lindy. Memory[EB/OL]. [2026-12-03].</a>
38. <a href="https://original.ifeng.com/c/8yLT38Uc7Ug">施言. 能刷抖音、替人给商家打电话，字节小豆深度实测：一边惊艳，一边添乱[EB/OL]. (2026-11-25)[2026-12-03].</a>
39. <a href="https://poke.com/docs/api">Poke. Poke API[EB/OL]. [2026-12-03].</a>
40. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/teamhub/internal/proactive/event.go#L118">simplexai-labs. linger: apps/teamhub/internal/proactive/event.go[CP/OL]. (2026-12-02)[2026-12-03].</a>
41. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/agent-features/proactive/judge.ts#L27">simplexai-labs. linger: apps/node-services/src/agent/agent-features/proactive/judge.ts[CP/OL]. (2026-11-10)[2026-12-03].</a>
42. <a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/hermes_cli/goals.py#L622">Nous Research. Hermes Agent: hermes_cli/goals.py[CP/OL]. (2026-12-01)[2026-12-03].</a>
43. <a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/gateway/run_goals.py#L346">Nous Research. Hermes Agent: gateway/run_goals.py[CP/OL]. (2026-11-29)[2026-12-03].</a>
44. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/docs/task-delegation.md#L39">simplexai-labs. Task Delegation[EB/OL]. (2026-11-16)[2026-12-03].</a>
45. <a href="https://open.manus.im/docs/v2/agents-overview">Manus. Agents[EB/OL]. [2026-12-03].</a>
46. <a href="https://www.lindy.ai/engineering/memory-agent">Flo Crivello. How we built the memory system at the core of Lindy Teammate[EB/OL]. (2026-08-16)[2026-12-03].</a>
47. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/features/skills">Nous Research. Skills System[EB/OL]. (2026-11-29)[2026-12-03].</a>
48. <a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs">OpenAI. Dots privacy, security, and safety FAQs[EB/OL]. (2026-12-02)[2026-12-03].</a>
49. <a href="https://tab.bot/security">Terrasoft, Inc. Security at Tab[EB/OL]. (2026-08-21)[2026-12-03].</a>
50. <a href="https://personalagentprotocol.org/docs/1.0/extensions/operations">Personal Agent Protocol. Personal Agent Protocol: Operations extension (version 1.0)[S/OL]. (2026-11-14)[2026-12-03].</a>
51. <a href="https://github.com/nano-muse/nanoMuse/blob/9567bce8f3de29f041ef6daefab7add012aa7a19/docs/harness.md">nanoMuse. nanoMuse on DeepSeek Harness[EB/OL]. (2026-11-26)[2026-12-03].</a>
52. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/executor/provider.ts#L42">simplexai-labs. linger: apps/node-services/src/agent/executor/provider.ts[CP/OL]. (2026-12-01)[2026-12-03].</a>
