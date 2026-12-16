![The Year of Personal AI Agents: What China and the US Are Building](/assets/blog/personal-agent-year-one/cover-en.png)

Microsoft gives Copilot Autopilot its own work email address. In China, you can ask WeChat’s Xiaowei about a post you’re reading and go straight to a service within WeChat. Where should a personal agent live? Even the first few products we looked at gave us very different answers.<sup>[<a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">13</a>, <a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">21</a>, <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">22</a>]</sup>

We reviewed dozens of personal AI agents for this survey. In the US, a number of teams have been building workspaces where an agent can keep going after you sign off. In China, some of the most interesting work starts with the apps people already use to message friends, manage projects or book a trip. Sometimes those approaches meet in the same product.

Early in 2026, OpenClaw took off on GitHub. Its lobster mascot gave the craze a name in China. People called setting up and tending to an agent “raising a lobster.” By the second half of the year, nearly every major AI company had a personal agent project. This may be the year the idea reached a mass audience.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/01-timeline-en.svg"><img src="/assets/blog/personal-agent-year-one/01-timeline-en.svg" alt="A timeline of 32 milestones in personal AI, through December 3, 2026" width="1440" height="2765" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">A timeline of 32 milestones in personal AI, through December 3, 2026</figcaption></figure>

Why did we need a new category at all? Claude Code and Codex could already take on difficult tasks and work through them independently. Plenty of everyday work, though, takes days, weeks or even months. A plan you put together on Monday may need revising on Friday, long after you’ve closed the chat.

The missing piece is **initiative**. How does an agent know when to pick the work back up? The story starts with OpenClaw.

## 01 How OpenClaw took off

### Staying online

For years, the usual way to get help from AI was to open an app, start a conversation and wait for the result. The next time you needed help, you opened the app again.

OpenClaw could **stay online**. At its center sits the Gateway, a long-running background service. When you send a message through an app like Telegram, the Gateway finds the right session and starts the agent. Closing the chat window leaves the Gateway running.

Early versions of OpenClaw used Pi’s AgentSession to handle the work itself. Pi already knew how to call models, use tools and manage a run. OpenClaw built the features of a personal assistant on top of that foundation.<sup>[<a href="https://github.com/openclaw/openclaw/tree/77e703c69b07a236c2f0962bd195e03aae1b8da0">1</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/02-openclaw-en.svg"><img src="/assets/blog/personal-agent-year-one/02-openclaw-en.svg" alt="How messages reached Pi in early versions of OpenClaw" width="1440" height="778" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">How messages reached Pi in early versions of OpenClaw</figcaption></figure>

One feature in particular changed how people used the system. With **Heartbeat**, you could write down what you wanted the assistant to check periodically in a file called `HEARTBEAT.md`.

> Check my inbox for messages that need a reply.
>
> See if I need to prepare for any upcoming meetings.
>
> Check for updates on a project I’m following.

At regular intervals, OpenClaw wakes the agent to review those instructions against current conditions. For a job with a fixed schedule, such as a news briefing every morning, OpenClaw also supports **cron jobs**.

With Heartbeat, you could leave an open-ended responsibility with the assistant. It could get started again without another message from you.

### The OpenClaw ecosystem

Getting an early OpenClaw installation up and running took some work. You had to install the software, configure a model, connect messaging channels and find a machine you could leave on.

That gave other teams an opening. Kimi Claw, DuClaw and MaxClaw offered hosted OpenClaw instances in the cloud. AutoClaw packaged it as a desktop app. Tencent’s QClaw let people reach their computers through WeChat.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/03-ecosystem-en.svg"><img src="/assets/blog/personal-agent-year-one/03-ecosystem-en.svg" alt="Five products built on OpenClaw" width="1440" height="862" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Five products built on OpenClaw</figcaption></figure>

Most of these early products kept the core architecture and focused on making installation and daily use easier. Some changed direction in the second half of the year. Tencent gradually moved QClaw users toward WorkBuddy. Xiaomi ended the miclaw trial in September.

OpenClaw also found its way into the workplace. In September, Microsoft introduced Copilot Autopilot. The OpenClaw team subsequently confirmed that Autopilot was built on OpenClaw, and Microsoft began contributing code upstream.<sup>[<a href="https://openclaw.ai/blog/microsoft-autopilot-openclaw/">2</a>]</sup>

## 02 Where personal agents took root

By the second half of the year, teams were moving beyond the original OpenClaw setup. The systems they already operated had a lot to do with the products they built.

### 2.1 US AI companies

A recurring question in the US products we reviewed was where an assistant could work while its user was offline.

- **OpenAI dots** gives each dot a cloud computer and memory of its own. You can set up several dots to look after different things.<sup>[<a href="https://openai.com/index/introducing-dots/">5</a>]</sup>
- **Meta Muse** also runs in an isolated cloud environment. Meta designed a separate set of protections for long-term access to personal apps.<sup>[<a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">8</a>]</sup>
- **Anthropic’s Claude Duet** periodically checks accounts you’ve authorized and prepares material you may need before you ask for it.<sup>[<a href="https://claude.com/resources/articles/claude-duet">7</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/04-dots.png"><img src="/assets/blog/personal-agent-year-one/04-dots.png" alt="OpenAI dots follows a cabinet delivery delay through to a change in the installation schedule." width="1920" height="1080" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">OpenAI dots follows a cabinet delivery delay through to a change in the installation schedule.<sup>[<a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/">6</a>]</sup></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/05-duet.png"><img src="/assets/blog/personal-agent-year-one/05-duet.png" alt="Claude Duet prepares an email for review." width="1920" height="1080" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Claude Duet prepares an email for review.</figcaption></figure>

Some teams went a step further and gave the assistant **an identity of its own**. Microsoft’s Copilot Autopilot can have an organizational identity, a mailbox and a workspace. The employer controls which resources it can reach.<sup>[<a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">13</a>]</sup>

A related idea shows up in Manus Cue. If you ask Cue to contact a hotel, the staff can follow up directly with Cue. You don’t have to relay every message between them.<sup>[<a href="https://www.manus.im/blog/introducing-manus-2-0">10</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/06-cue.jpg"><img src="/assets/blog/personal-agent-year-one/06-cue.jpg" alt="Manus Cue calls a hotel to ask about rates." width="1287" height="2796" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Manus Cue calls a hotel to ask about rates.<sup>[<a href="https://apps.apple.com/us/app/cue-by-manus/id6808613358">11</a>]</sup></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/07-autopilot.png"><img src="/assets/blog/personal-agent-year-one/07-autopilot.png" alt="Copilot Autopilot reschedules a meeting." width="3000" height="1964" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Copilot Autopilot reschedules a meeting.<sup>[<a href="https://www.microsoft.com/en-us/copilot/features/autopilot">15</a>]</sup></figcaption></figure>

Grok Bot lets people duplicate and share a configured assistant. Someone else can reuse the role, skills and scheduled jobs. Personal memories and conversation history stay with the original user by default.<sup>[<a href="https://docs.grok.com/grok-bot/bots">12</a>]</sup>

Google built Gemini Spark on its existing Antigravity harness. Perplexity’s Personal Computer brings the user’s own machine into the picture. In November, Perplexity introduced a fully local option for supported Macs.<sup>[<a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">16</a>, <a href="https://www.perplexity.ai/personal-computer">17</a>]</sup>

### 2.2 Chinese AI companies

For a different starting point, consider the apps people in China already use to shop, plan trips, talk to friends and work together. Many of the services a personal assistant needs are available inside those apps.

- **ByteDance’s Xiaodou** can connect to Feishu, a workplace collaboration app, to spot items that need attention. It can also draw on platforms such as Douyin for research.<sup>[<a href="https://apps.apple.com/cn/app/id6815582077">19</a>]</sup>
- **Alibaba’s Qianwen Go** can use existing apps and services through a cloud phone or cloud computer.<sup>[<a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup>
- **WeChat’s Xiaowei** draws on WeChat posts and Mini Programs, lightweight apps that run inside WeChat. Readers can ask follow-up questions and use related services without leaving the app.<sup>[<a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">21</a>, <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">22</a>]</sup>
- **Ant Group’s LingGuang 2.0** keeps track of orders and expenses. After booking a hotel, you can ask it to keep watching the price.<sup>[<a href="https://www.antgroup.com/en/news-media/press-releases/1793066400000">23</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/08-xiaodou-qianwen-en.png"><img src="/assets/blog/personal-agent-year-one/08-xiaodou-qianwen-en.png" alt="Xiaodou recommends reading material. Qianwen Go builds a dashboard for tracking consumer tech trends." width="1278" height="1230" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Xiaodou recommends reading material. Qianwen Go builds a dashboard for tracking consumer tech trends.<sup>[<a href="https://apps.apple.com/cn/app/id6815582077">19</a>, <a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup> English adaptation · <a href="/assets/blog/personal-agent-year-one/08-xiaodou-qianwen.png">Original Chinese image</a></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/09-lingguang-en.png"><img src="/assets/blog/personal-agent-year-one/09-lingguang-en.png" alt="LingGuang monitors the price of a refrigerator and flags an expiring coupon." width="939" height="1674" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">LingGuang monitors the price of a refrigerator and flags an expiring coupon.<sup>[<a href="https://apps.apple.com/cn/app/id6751496092">24</a>]</sup> English adaptation · <a href="/assets/blog/personal-agent-year-one/09-lingguang.png">Original Chinese image</a></figcaption></figure>

One useful capability in Xiaodou and Qianwen Go is decidedly low-tech. They can **make phone calls for you**. If a restaurant or hotel has no public API, the assistant can still call and ask a question.<sup>[<a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">18</a>]</sup>

Another group of products grew out of office software and developer tools. Tencent’s WorkBuddy supports both local and cloud tasks. Alibaba’s QBot and ByteDance’s TRAE Bao added personal assistance and background task management to existing coding agents.<sup>[<a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">25</a>]</sup>

Coding agents already know how to work with files, use tools and deliver a finished piece of work. Those skills transfer to a surprising amount of office work.

The comparison gets more interesting where the two approaches overlap. Qianwen Go uses cloud computers to reach familiar services. Perplexity can run directly on a Mac. Where the agent runs and where the user encounters it are separate design decisions.<sup>[<a href="https://www.perplexity.ai/personal-computer">17</a>, <a href="https://apps.apple.com/cn/app/id6466733523">20</a>]</sup>

### 2.3 Phone makers

Phone makers have two advantages. The operating system can pick up signals from everyday activity, and it can invoke functions that the system and its apps expose.

- Huawei’s Xiaoyi can start a task when conditions such as time or location match.<sup>[<a href="https://consumer.huawei.com/cn/support/content/zh-cn16071005/">26</a>]</sup>
- OPPO’s Xiaobu can collect to-dos and surface reminders when they matter.<sup>[<a href="https://www.coloros.com/version/coloros17/">27</a>]</sup>
- Honor’s YOYO can answer calls and pull action items from the conversation.<sup>[<a href="https://www.honor.com/cn/magic-os/">32</a>]</sup>
- Xiaomi’s Super XiaoAI and vivo’s BlueLM Xiao V can search for files across devices.<sup>[<a href="https://hyperos.mi.com/">30</a>, <a href="https://m.vivo.com.cn/originos">33</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/10-xiaoyi-xiaobu-en.png"><img src="/assets/blog/personal-agent-year-one/10-xiaoyi-xiaobu-en.png" alt="Huawei’s Xiaoyi sets up a recurring task. OPPO’s Xiaobu collects to-dos and suggests actions." width="1129" height="1393" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Huawei’s Xiaoyi sets up a recurring task. OPPO’s Xiaobu collects to-dos and suggests actions. English adaptation · <a href="/assets/blog/personal-agent-year-one/10-xiaoyi-xiaobu.png">Original Chinese image</a></figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/11-yoyo-vivo-en.png"><img src="/assets/blog/personal-agent-year-one/11-yoyo-vivo-en.png" alt="Honor’s YOYO answers a call. vivo’s Xiao V finds slides on a computer and related recordings on a phone." width="1240" height="1269" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:none" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Honor’s YOYO answers a call. vivo’s Xiao V finds slides on a computer and related recordings on a phone.<sup>[<a href="https://www.honor.com/cn/magic-os/">32</a>, <a href="https://m.vivo.com.cn/originos">33</a>]</sup> English adaptation · <a href="/assets/blog/personal-agent-year-one/11-yoyo-vivo.png">Original Chinese image</a></figcaption></figure>

Two technical choices stand out. Apple’s App Intents and AppEntity let apps expose **structured data and actions** directly to the system. An agent can use those interfaces for operations that would otherwise require simulating taps on the screen.<sup>[<a href="https://developer.apple.com/videos/play/wwdc2026/240/">28</a>]</sup>

vivo divides the work between a phone and the cloud. Its on-device model, BlueLM-Nano, handles everyday signals and personal memory. A cloud model tackles more complex tasks. The BlueLM harness gives the assistant access to system functions.<sup>[<a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">31</a>]</sup>

These designs give agents new ways to learn what’s happening and to act on it. As on-device models improve, more of the work that needs to run continuously may fit on a personal device.

### 2.4 Open-source projects and startups

Open-source projects let us look at the code behind a particular behavior. Several teams saved themselves a great deal of work by **reusing an existing agent harness**, the software that manages a model’s context, tools and execution.

1. **Linger** works with Claude Code, Codex and Pi.
2. **nanoMuse** integrates DeepSeek Harness on the desktop and focuses on coordinating work between a phone and a computer.
3. **QwenPaw** provides an adapter for the Codex harness.

Startups have also explored different ways to get work done. With Poke, you can hand off a task in a message, much as you’d text a friend. Some requests that the AI can’t handle on its own can go to a person.<sup>[<a href="https://poke.com/">34</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/12-poke.png"><img src="/assets/blog/personal-agent-year-one/12-poke.png" alt="Poke sends a reminder to sign a contract." width="1206" height="2622" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Poke sends a reminder to sign a contract.</figcaption></figure>

Tab focuses on calls, reservations and other tasks that involve real businesses. A small detail in its hotel example caught our attention. When Tab changes a reservation, it needs a new confirmation number before it can report success.<sup>[<a href="https://tab.bot/">35</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/13-tab.png"><img src="/assets/blog/personal-agent-year-one/13-tab.png" alt="Tab reports the new dates and confirmation number after changing a hotel booking." width="1572" height="3408" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Tab reports the new dates and confirmation number after changing a hotel booking.</figcaption></figure>

The developers of these products keep running into the same questions. How does an agent know when to get to work? How can one assignment survive weeks of interruptions? How does the assistant decide which parts of a day’s worth of personal information to remember?

The implementations tell us more than the product descriptions do.

## 03 How personal agents work

### 3.1 When should an agent take the initiative?

There are three decisions to make.

- **When should the model run?** Calling it for every incoming message gets expensive.
- **What needs attention?** The assistant needs to know what you’re working on to judge whether a new development matters.
- **When should it interrupt you?** You may want it working in the background a lot more often than you want to hear from it.

OpenClaw’s original Heartbeat gave the agent regular opportunities to look around. An assistant can also subscribe to events from other systems or start a task at a time you specify.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/14-triggers-en.svg"><img src="/assets/blog/personal-agent-year-one/14-triggers-en.svg" alt="Direct requests, scheduled checks and changes in the outside world can all set work in motion." width="1440" height="634" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Direct requests, scheduled checks and changes in the outside world can all set work in motion.</figcaption></figure>

Each additional app brings more events to process. Linger deals with this by **grouping messages** over a short period before handing them to the model. Suppose a project group is debating whether to postpone a release. The assistant can read dozens of messages together, including the decision at the end. That saves it from having to interpret each proposal while the team is still making up its mind.

Linger also uses code to decide when to deliver events. Routine updates that arrive overnight can wait until morning. If someone cancels a timed meeting scheduled to start during quiet hours, the cancellation can bypass that delay and proceed to the remaining delivery checks.<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/teamhub/internal/proactive/event.go#L118">40</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/15-quiet-hours-en.svg"><img src="/assets/blog/personal-agent-year-one/15-quiet-hours-en.svg" alt="Linger can evaluate a last-minute cancellation during quiet hours. It still has to decide whether to send an alert." width="1440" height="790" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Linger can evaluate a last-minute cancellation during quiet hours. It still has to decide whether to send an alert.</figcaption></figure>

The stateful triggers that OpenClaw added later in the year apply a similar principle. Code can check whether an external condition has changed and call the model only when the condition is met. It makes sense to put the checks that ordinary code can handle ahead of the model call.

Deciding whether a development actually warrants action is harder.

One person testing Xiaodou connected it to Feishu. The assistant promptly found five places in a project document where illustrations were missing. It even pinpointed each spot.<sup>[<a href="https://original.ifeng.com/c/8yLT38Uc7Ug">38</a>]</sup>

**The project had been over for some time.**

The assistant needed to know the current state of the work to understand what it had found. Linger gives its assistant a list of unfinished items and the user’s reminder preferences alongside each new event. That helps it evaluate the information in context.<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/agent-features/proactive/judge.ts#L27">41</a>]</sup>

An assistant can also **update its understanding before deciding whether to notify you**. It might record a change to a project schedule as soon as it learns about it, then interrupt you only if that change affects what you need to do next.

A good personal agent should be able to work frequently in the background and get in touch sparingly.

### 3.2 Keeping a goal alive across many runs

Tracking a project, watching a price or completing a lengthy research assignment can take many conversations. Two practical questions follow. How do you keep a piece of work moving across separate model runs? And how do you keep talking to the assistant while it’s busy?

Hermes Agent gives a Goal a record of its own, including the objective, completion status and execution budget. If the goal is active and has no pending wait condition, Hermes checks progress at the end of the turn and decides whether to carry on.<sup>[<a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/hermes_cli/goals.py#L622">42</a>]</sup>

There’s a revealing detail in the source code. When a user resumes a paused Goal, Hermes updates its status **and puts a continuation instruction on the input queue**.<sup>[<a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/gateway/run_goals.py#L346">43</a>]</sup>

Saving the goal is straightforward. Getting an unfinished goal back onto the execution schedule takes additional work.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/16-goals-en.svg"><img src="/assets/blog/personal-agent-year-one/16-goals-en.svg" alt="One launch goal can span several tasks and runs within the same conversation." width="1440" height="821" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">One launch goal can span several tasks and runs within the same conversation.</figcaption></figure>

Linger keeps the conversation responsive by separating the foreground assistant from its background workers. You talk to Meta, which can delegate assignments to AlterEgo workers. You can keep chatting with Meta while several research jobs run. Each agent supports up to ten concurrent background tasks.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/17-delegation-en.svg"><img src="/assets/blog/personal-agent-year-one/17-delegation-en.svg" alt="Meta gives each background worker a separate brief and session." width="1440" height="1048" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Meta gives each background worker a separate brief and session.</figcaption></figure>

Meta writes a brief for each assignment. The worker gets its own session and working directory, with just the context it needs from the main conversation. Tasks can share their results through files.

Another useful distinction is the one Linger draws between a **Task** and an **Attempt**. Suppose the assistant finishes a research report today and you ask for a few more examples tomorrow. It’s the same Task with a new Attempt. The work already on disk is available to build on.<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/docs/task-delegation.md#L39">44</a>]</sup>

A single assignment often lasts much longer than a model run. Tracking goals, tasks and individual attempts separately makes it easier to resume work, delegate it over long periods and run several jobs in parallel.

### 3.3 What an assistant should remember

**Information expires at different rates.** Your food preferences might stay the same for years. The next email could change everything the assistant knows about a project.

OpenClaw stores memories in files you can inspect and edit. The transparency is useful. Over time, the system still has to deal with stale entries and records that contradict one another.

Lindy made memory maintenance a background job. In Teammate, a Memory Agent revisits personal memory and team memory separately every 12 hours. After the update, code checks file sizes and verifies that the index can still find the files.<sup>[<a href="https://www.lindy.ai/engineering/memory-agent">46</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/18-lindy-en.svg"><img src="/assets/blog/personal-agent-year-one/18-lindy-en.svg" alt="Lindy’s Memory Agent updates personal and team records on separate cycles." width="1440" height="830" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Lindy’s Memory Agent updates personal and team records on separate cycles.</figcaption></figure>

These checks tell you whether the files are well structured and accessible. They tell you very little about whether the contents are true.

Linger’s Dreaming mechanism also maintains rules for future behavior. If you keep dismissing one kind of proactive reminder, it can turn that feedback into a rule for when to stay quiet. A memory can change how the assistant behaves the next time a similar event comes in.

The assistant’s own experience is worth saving, too. Hermes Agent can turn a procedure it worked out during a task into a **reusable skill**. Once it figures out how to use an internal system, it may be able to apply that method the next time a similar request comes along.<sup>[<a href="https://hermes-agent.nousresearch.com/docs/user-guide/features/skills">47</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/19-skills-en.svg"><img src="/assets/blog/personal-agent-year-one/19-skills-en.svg" alt="Hermes saves a procedure as a skill that it can load on a later run." width="1440" height="504" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Hermes saves a procedure as a skill that it can load on a later run.</figcaption></figure>

Personal memory has to keep pace with changes in your life. Practical know-how can accumulate over time. Ideally, a long-serving assistant gets to know both you and the way you work.

### 3.4 Where the work runs and which tools it can reach

It’s easy to keep a machine running in the cloud. Many of the files, apps and signed-in accounts an assistant needs live **on your own devices**.

OpenAI dots and Meta Muse give the agent a separate cloud environment. Linger can use the files and tools already on your computer. WorkBuddy supports both options. Its documentation spells out the trade-off. A scheduled cloud task can run with your computer offline, but it can’t read your local directories directly.<sup>[<a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">25</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/20-environments-en.svg"><img src="/assets/blog/personal-agent-year-one/20-environments-en.svg" alt="Different execution environments give agents access to different resources." width="1440" height="842" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Different execution environments give agents access to different resources.</figcaption></figure>

Perplexity has expanded its local execution options over the year. Early versions of Personal Computer coordinated access to local resources from the cloud. Local mode, introduced in November, can run the model, the harness and the task itself on a supported Mac.<sup>[<a href="https://www.perplexity.ai/personal-computer">17</a>]</sup>

Phone makers are exploring another division of labor. At vivo, BlueLM-Nano handles ongoing sensing and personal memory on the device. More demanding tasks go to a cloud model.<sup>[<a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">31</a>]</sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/21-vivo-en.svg"><img src="/assets/blog/personal-agent-year-one/21-vivo-en.svg" alt="How vivo splits work between the phone and the cloud" width="1440" height="812" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">How vivo splits work between the phone and the cloud</figcaption></figure>

Even a modest on-device model can do a lot of routine information processing. That can reduce the cost of repeatedly calling a large cloud model.

The next question is **how an app makes its actions available to an agent**. With Apple’s App Intents and AppEntity, developers can expose structured data and operations to the system. An agent can call those interfaces directly, reducing the need to imitate taps.<sup>[<a href="https://developer.apple.com/videos/play/wwdc2026/240/">28</a>]</sup>

And when a business has no API, a phone call is still an option. Xiaodou and Qianwen Go can call a restaurant, ask about the wait and report back.<sup>[<a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">18</a>]</sup>

What an assistant can accomplish depends heavily on the resources it can reach. Better coordination between devices and the cloud, along with richer app interfaces, gives the agent more places to work.

### 3.5 Permissions and reliable execution

Once an assistant has ongoing access to your apps and can act on your behalf, three questions deserve particular attention.

- How can the assistant use an account without seeing its actual credentials?
- Which actions can it take on its own, and which need your approval?
- If a run fails partway through, how can it tell whether an external action succeeded?

Meta Muse isolates credentials from the agent. The execution environment holds a substitute token. When the agent sends a request to an external app, a separate security component checks that the request is within the authorized scope. The system inserts the actual token as the request leaves that boundary.<sup>[<a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">8</a>]</sup>

**The agent never needs to handle the real credential.**

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/22-muse-en.svg"><img src="/assets/blog/personal-agent-year-one/22-muse-en.svg" alt="How Muse separates credentials from the agent’s execution environment" width="1440" height="976" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">How Muse separates credentials from the agent’s execution environment</figcaption></figure>

Muse can also filter sensitive data in responses from apps. Even after you grant access to your inbox, the system can restrict access to one-time verification codes in email.

OpenAI dots draws a boundary around proactive background research. During that phase, a dot can read information you’ve authorized and update its private notes. It can’t write directly to external apps. That leaves the user in control of outward-facing changes while the agent prepares the work.<sup>[<a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs">48</a>]</sup>

Reliability brings us back to a familiar software engineering problem. Imagine an assistant booking a hotel for you. It submits the reservation and the connection drops before the confirmation arrives. Retrying could book a second room. Reporting failure could also be wrong.

When the outcome of a browser payment is uncertain, Tab **blocks automatic resubmission**. It requires confirmation matching the current transaction before treating a purchase as complete.<sup>[<a href="https://tab.bot/security">49</a>]</sup>

Muse’s Poppy protocol gives the merchant a role in preventing duplicates. Where the merchant supports the Operations extension, the assistant can retry with the original approval. If the merchant has already carried out the operation, it returns the earlier result.<sup>[<a href="https://personalagentprotocol.org/docs/1.0/extensions/operations">50</a>]</sup>

Software engineers know this property as **idempotency**. As agents begin handling payments and reservations, their designers have to account for a problem that once sat largely with the business systems processing those transactions.

## 04 What belongs in the harness?

As we went through this year’s products, we kept finding personal agents built on **harnesses that already existed**.

A harness is the software that lets a model get work done. It assembles context, makes tools available and hands the results of a tool call back to the model so it can keep working. Claude Code, Codex, Pi and DeepSeek Harness all do this.

Developers have spent years refining those systems. A team building a personal assistant can put that engineering to use in at least three ways.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/23-reuse-en.svg"><img src="/assets/blog/personal-agent-year-one/23-reuse-en.svg" alt="Hosting a complete agent, integrating a harness and supporting multiple harnesses" width="1440" height="916" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">Hosting a complete agent, integrating a harness and supporting multiple harnesses</figcaption></figure>

### Host the entire agent

Kimi Claw is a good example. A user creates a cloud instance of OpenClaw through Kimi. OpenClaw already manages sessions, tool calls, memory and scheduling. Kimi provides the hosting and the interface through which the user reaches it.

LightVela’s relationship with Hermes Agent is similar. A team can get a product working quickly by reusing a complete system. It also inherits many of the architectural choices made upstream.

### Integrate a harness into the product

The desktop version of nanoMuse uses DeepSeek Harness to manage sessions, call tools and carry out tasks. The nanoMuse team handles device connections and coordinates work across devices.<sup>[<a href="https://github.com/nano-muse/nanoMuse/blob/9567bce8f3de29f041ef6daefab7add012aa7a19/docs/harness.md">51</a>]</sup>

Imagine asking your phone to organize the files on your computer. nanoMuse needs to route the job to the right computer and start DeepSeek Harness there. If you pick up your phone later and ask it to keep going, nanoMuse has to find the original session on that computer.

**nanoMuse handles the handoff between devices.** DeepSeek Harness can take care of calling the model, reading the files and completing the job.

Google has also said that Gemini Spark uses the existing Antigravity harness. Google hasn’t published the full integration protocol, but the example shows how teams can develop the assistant and the execution system separately.<sup>[<a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">16</a>]</sup>

### Support several harnesses

Linger works with Claude Code, Codex and Pi. You choose which one to use, and Linger starts it through the appropriate interface.

Those interfaces differ considerably. Codex exposes methods for creating and resuming native threads through its app-server. Pi manages sessions through its own interprocess communication protocol.

Linger implements an adapter for each harness and puts a **common execution interface** in front of them. To start a background task, Linger passes in the assignment, relevant context and working directory. The adapter handles the details of communicating with Claude Code, Codex or Pi.<sup>[<a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/executor/provider.ts#L42">52</a>]</sup>

This gives an assistant more freedom to choose what runs each new job. Moving a long-running session to a different harness is a harder problem. Each system stores history and manages tools in its own way.

We’ve been experimenting with this in hi harness. We represent the exchange with the user as a `conversation`. When you switch harnesses, you can take the **visible conversation history** into a new session and keep talking. Tool state, approvals and the execution environment stay in the original session.

That lets you use a familiar harness for a given task without tying the whole conversation to one model in one tool. The [implementation is on GitHub](https://github.com/hi-harness/hi-harness). We’ll go into the details in a separate article.

### Dividing responsibility between the agent and the harness

Suppose you ask an assistant to follow a project through launch. One afternoon, someone in the project chat announces a delay.

The personal agent first has to receive the message, identify the project and consult the record of earlier work to understand the implications. If the launch plan needs revising, the assistant can start a harness and pass it the relevant files and a specific assignment.

**The harness reads the material, works out the impact and produces an updated plan.** The personal agent then records the latest developments, checks whether the original goal needs adjusting and decides whether you need to hear about the change right away.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-year-one/24-responsibilities-en.svg"><img src="/assets/blog/personal-agent-year-one/24-responsibilities-en.svg" alt="The personal agent follows the project over time. The harness takes on a specific assignment and returns the result." width="1440" height="1217" loading="lazy" decoding="async" style="width:auto;height:auto;margin:0 auto;max-height:46rem" /></a><figcaption style="font-size:.88em;line-height:1.55;text-align:center;margin-top:.7em;color:var(--soft)">The personal agent follows the project over time. The harness takes on a specific assignment and returns the result.</figcaption></figure>

Producing the revised plan is one part of the job. Someone still has to **keep track of the commitments that matter to you**, decide when to start work, choose an environment to run it in and check what remains after each run.

Teams are still deciding where those responsibilities belong.

OpenClaw and Hermes Agent handle execution, scheduling, long-term goals and memory within their own systems. This gives their developers close control over a run and room to introduce new behavior while the model is working.

Linger and nanoMuse separate the personal assistant from the underlying harness to different degrees. Reusing an existing execution system gives those teams more time to work on long-running commitments and cross-device coordination.

Macaron’s research also explores designing the model and the harness together, giving the team a way to investigate these questions at the model level.

As harnesses mature, we think the personal agent could become a distinct layer of software. Its most valuable job may be **organizing the work you’ve entrusted to it over time**.

## 05 What we’re taking away from this year

At the start of the year, people were busy installing skills for their lobsters. By December, more and more products were offering to take ongoing responsibilities off people’s hands.

The difference between Microsoft’s mailbox and WeChat’s Mini Programs tells us something about how an assistant gets to work. It tells us much less about how it knows when to stop.

Think back to those five missing illustrations. An assistant can read a stack of documents, identify every omission and still ask someone to finish a project that ended months ago. It can also do exactly what you asked today and miss the fact that the job needs picking up again on Friday.

Improving the model alone will only get us part of the way. We need ways to keep an assistant informed, help it understand the work in progress and **revise its judgment when circumstances change**.

OpenClaw, Hermes, Linger and Muse have given us concrete designs to study this year. As more developers take up these questions, we expect to see plenty of new approaches.

The question we keep coming back to is how to use the harnesses people already know to help them follow through on the work they’ve handed over. That’s why we started building hi harness.

Thanks for reading. If you found this useful, we’d love a star on [GitHub](https://github.com/hi-harness/hi-harness).

[Visit hi harness](https://hi-harness.com/) · [Explore the source code](https://github.com/hi-harness/hi-harness)

![hi harness supports Codex, Claude Code, OpenCode, OpenClaw, Pi, Antigravity, and DeepSeek Harness.](/docs/assets/readme/hero-en.webp)

## References

1. <a href="https://github.com/openclaw/openclaw/tree/77e703c69b07a236c2f0962bd195e03aae1b8da0">OpenClaw. openclaw 2026.1.29. (2026-01-30).</a>
2. <a href="https://openclaw.ai/blog/microsoft-autopilot-openclaw/">Graham McBain. Microsoft Autopilot is built on OpenClaw. The contributions go both ways. (2026-09-25).</a>
3. <a href="https://github.com/openclaw/openclaw/tree/6a27c358fd6ccffdaa274b0760eb99085835b588">OpenClaw. openclaw 2026.12.1. (2026-12-02).</a>
4. <a href="https://github.com/openclaw/openclaw/blob/6a27c358fd6ccffdaa274b0760eb99085835b588/docs/tools/goal.md#L14">OpenClaw. Goal. (2026-12-02).</a>
5. <a href="https://openai.com/index/introducing-dots/">OpenAI. Introducing dots. (2026-09-29).</a>
6. <a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt/">OpenAI. Bringing dots to more people in ChatGPT. (2026-12-02).</a>
7. <a href="https://claude.com/resources/articles/claude-duet">Anthropic. Introducing Claude Duet. (2026-10-21).</a>
8. <a href="https://muse.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse">Tarek Sheasha. How We Built Safety Into Muse. (2026-09-08).</a>
9. <a href="https://apps.apple.com/us/app/muse-from-meta/id6760173601">Meta Platforms, Inc. Muse from Meta.</a>
10. <a href="https://www.manus.im/blog/introducing-manus-2-0">Manus. Introducing Manus 2.0. (2026-09-28).</a>
11. <a href="https://apps.apple.com/us/app/cue-by-manus/id6808613358">BUTTERFLY EFFECT PTE. LTD. Cue: Your Personal AI Agent.</a>
12. <a href="https://docs.grok.com/grok-bot/bots">SpaceXSI. Create and manage Bots. (2026-11-23).</a>
13. <a href="https://www.microsoft.com/insidetrack/blog/launching-the-personal-agent-era-how-were-rolling-out-autopilot-at-microsoft/">Alex Fleck. Launching the personal agent era: How we’re rolling out Autopilot at Microsoft. (2026-11-19).</a>
14. <a href="https://apps.apple.com/us/app/grok-bot/id6794501026">X Corp. Grok Bot.</a>
15. <a href="https://www.microsoft.com/en-us/copilot/features/autopilot">Microsoft. Microsoft Autopilot | Always-On Personal AI Agent for Work.</a>
16. <a href="https://blog.google/innovation-and-ai/products/gemini-app/next-evolution-gemini-app/">Josh Woodward. The Gemini app becomes more agentic, delivering proactive, 24/7 help. (2026-05-19).</a>
17. <a href="https://www.perplexity.ai/personal-computer">Perplexity. Personal Computer for Mac.</a>
18. <a href="https://m.nbd.com.cn/articles/2026-11-26/4659127.html">Li Yutong. Testing Xiaodou and Qianwen Go as they move from chat to action. National Business Daily, November 26, 2026.</a>
19. <a href="https://apps.apple.com/cn/app/id6815582077">Beijing Chuntian Zhiyun Technology. Xiaodou, a personal AI assistant from Doubao. App Store.</a>
20. <a href="https://apps.apple.com/cn/app/id6466733523">Shanghai Zhixin Puhui Technology. Qianwen, Alibaba’s AI assistant. App Store.</a>
21. <a href="https://www.tencent.com/wp-content/uploads/2026/10/c700_Joshua-PS-Publication-Announcement.pdf#page=108">Tencent Holdings. Publication of the pricing supplement under the Global Medium Term Note Programme. Weixin appendix, p. 108, October 22, 2026.</a>
22. <a href="https://oper.my-qcloud.com/cgi-bin/readtemplate?lang=zh_CN&amp;s=privacy&amp;t=weixin_agreement">Tencent. Weixin Privacy Protection Guidelines. August 17, 2026.</a>
23. <a href="https://www.antgroup.com/en/news-media/press-releases/1793066400000">Ant Group. Ant Group Upgrades LingGuang to 2.0, Turning Its AI Assistant into a Proactive Personal Agent. (2026-10-27).</a>
24. <a href="https://apps.apple.com/cn/app/id6751496092">Alipay (Hangzhou) Technology. LingGuang, a personal assistant for everyday tasks. App Store.</a>
25. <a href="https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Automation-Guide">Tencent WorkBuddy. Scheduled tasks. December 3, 2026.</a>
26. <a href="https://consumer.huawei.com/cn/support/content/zh-cn16071005/">Huawei Consumer. An introduction to automated tasks.</a>
27. <a href="https://www.coloros.com/version/coloros17/">OPPO. ColorOS 17 features.</a>
28. <a href="https://developer.apple.com/videos/play/wwdc2026/240/">Dan Niemeyer. Build intelligent Siri experiences with App Schemas. (2026-06-08).</a>
29. <a href="https://www.apple.com/newsroom/2026/09/siri-ai-a-profoundly-more-capable-and-personal-assistant-is-here/">Apple. Siri AI, a profoundly more capable and personal assistant powered by the next generation of Apple Intelligence, is here. (2026-09-14).</a>
30. <a href="https://hyperos.mi.com/">Xiaomi. HyperOS 4.</a>
31. <a href="https://www.vivo.com.cn/brand/news/detail?id=1389&amp;type=1">vivo. Advances in vivo’s AI strategy, OriginOS 7 and BlueOS 4. September 16, 2026.</a>
32. <a href="https://www.honor.com/cn/magic-os/">Honor. MagicOS 11 and the new YOYO assistant.</a>
33. <a href="https://m.vivo.com.cn/originos">vivo. OriginOS.</a>
34. <a href="https://poke.com/">Poke. Poke – Chat with Poke.</a>
35. <a href="https://tab.bot/">Terrasoft, Inc. Tab | Meet your assistant in Messages.</a>
36. <a href="https://apps.apple.com/us/app/omi-smart-meeting-notes/id6502156163">Based Hardware. Omi - Smart Meeting Notes.</a>
37. <a href="https://docs.lindy.ai/teammate/memory">Lindy. Memory.</a>
38. <a href="https://original.ifeng.com/c/8yLT38Uc7Ug">Shi Yan. Testing ByteDance’s Xiaodou with Douyin and calls to local businesses. November 25, 2026.</a>
39. <a href="https://poke.com/docs/api">Poke. Poke API.</a>
40. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/teamhub/internal/proactive/event.go#L118">simplexai-labs. linger: apps/teamhub/internal/proactive/event.go. (2026-12-02).</a>
41. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/agent-features/proactive/judge.ts#L27">simplexai-labs. linger: apps/node-services/src/agent/agent-features/proactive/judge.ts. (2026-11-10).</a>
42. <a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/hermes_cli/goals.py#L622">Nous Research. Hermes Agent: hermes_cli/goals.py. (2026-12-01).</a>
43. <a href="https://github.com/NousResearch/hermes-agent/blob/a6d60eda2aa6d0bf59189a79647ca8e35600a141/gateway/run_goals.py#L346">Nous Research. Hermes Agent: gateway/run_goals.py. (2026-11-29).</a>
44. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/docs/task-delegation.md#L39">simplexai-labs. Task Delegation. (2026-11-16).</a>
45. <a href="https://open.manus.im/docs/v2/agents-overview">Manus. Agents.</a>
46. <a href="https://www.lindy.ai/engineering/memory-agent">Flo Crivello. How we built the memory system at the core of Lindy Teammate. (2026-08-16).</a>
47. <a href="https://hermes-agent.nousresearch.com/docs/user-guide/features/skills">Nous Research. Skills System. (2026-11-29).</a>
48. <a href="https://help.openai.com/en/articles/20001529-dots-privacy-security-and-safety-faqs">OpenAI. Dots privacy, security, and safety FAQs. (2026-12-02).</a>
49. <a href="https://tab.bot/security">Terrasoft, Inc. Security at Tab. (2026-08-21).</a>
50. <a href="https://personalagentprotocol.org/docs/1.0/extensions/operations">Personal Agent Protocol. Personal Agent Protocol: Operations extension (version 1.0). (2026-11-14).</a>
51. <a href="https://github.com/nano-muse/nanoMuse/blob/9567bce8f3de29f041ef6daefab7add012aa7a19/docs/harness.md">nanoMuse. nanoMuse on DeepSeek Harness. (2026-11-26).</a>
52. <a href="https://github.com/simplexai-labs/linger/blob/03d30680dad38f9e59816b003e42ea6a81270a46/apps/node-services/src/agent/executor/provider.ts#L42">simplexai-labs. linger: apps/node-services/src/agent/executor/provider.ts. (2026-12-01).</a>
