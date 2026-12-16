<style>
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

![How do personal agents follow through?](/assets/blog/personal-agent-delegation/cover-en.png)

People are moving beyond one-off questions. They’re asking personal agents to follow up on work that spans days or weeks.

You might ask the same agent to track a project, handle email, prepare for meetings, and remind you about personal errands. Each of those commitments generates a steady stream of messages and changes. The agent has to work out which updates matter to an existing goal, whether to act on them, and when to tell you.

A lot of that work happens outside the model. The system has to filter events, route them to the right goal, and decide when to run.

We'll look at how existing products distribute incoming messages, examine one approach in detail, and work through the design questions it raises. That approach gives each long-term goal a persistent conversation of its own, a **Goal Session**.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-001.png"><img src="/assets/blog/personal-agent-delegation/en-001.png" alt="As an agent shifts from answering individual questions to staying available over time, the bottleneck moves to the layer that handles incoming information." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 01. As an agent shifts from answering individual questions to staying available over time, the bottleneck moves to the layer that handles incoming information.</figcaption></figure>

By the second half of 2026, Meta Muse, OpenAI Dots, Grok Bot, Doubao's Xiaodou, Today AI, and Ant Group's LingGuang were all moving in the same direction. So were open-source projects like DeepSeek Super-agent, Linger, and nanoMuse. They were taking on a longer commitment to keep an eye on something and pick up unfinished work when circumstances changed.

There's demand for that kind of help. According to Sensor Tower, Meta Muse passed 10 million US downloads in its first 40 days.<sup><a href="https://techcrunch.com/2026/10/20/metas-muse-hits-10m-u-s-downloads-in-40-days-a-milestone-reached-by-only-11-other-apps/">[1]</a></sup>

Keeping people around is harder. In a separate study of its user panel, Siana Marketing found that just 17.1% of new users were still active on day 30.<sup><a href="https://www.sianamarketing.com/resources/meta-muse-usage-statistics">[2]</a></sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-002.png"><img src="/assets/blog/personal-agent-delegation/en-002.png" alt="About 17 out of 100 new Muse users in the panel were still active on day 30." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 02. About 17 out of 100 new Muse users in the panel were still active on day 30.</figcaption></figure>

Models can already write code, read email, and operate a browser. Why is it still so hard to get one to keep track of something for you? Many teams start by connecting more apps, improving memory retrieval, or getting several agents to work together. All three help. They leave a more basic question open.

When an agent stays available, messages, email, calendar updates, and changes in status keep coming. Both human attention and a model's context window have limits. **Which part of the system should take responsibility for each piece of information?**

Turning a continuous stream of input into a small number of useful actions takes a persistent place to collect and interpret that input. Many products organize this work around a long-term goal.

We'll start with four ways to route messages. Then we'll trace what happens inside a Goal Session and examine four problems that anyone building one has to solve.

## 1 How personal agents route messages

The clearest distinction between these products is the unit of work that receives an update. Where does a new message land first? Who decides what it means? Who acts on it?

### 1.1 Direct routing to a ticket in DeepSeek Super-agent

Super-agent is an open-source research prototype from the DeepSeek Harness team.<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup><sup><a href="https://github.com/deepseek-ai/dsh-superagent-prototype">[4]</a></sup> It starts with two objects familiar to software engineers, a Ticket for the work and a Thread for the events around it. That gives the system a more concrete starting point than a broad personal aspiration.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-003.png"><img src="/assets/blog/personal-agent-delegation/en-003.png" alt="Super-agent sends the first event through the Router. Once a Worker subscribes to the thread, later events go straight to it." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 03. Super-agent sends the first event through the Router. Once a Worker subscribes to the thread, later events go straight to it.</figcaption></figure>

There are two layers. An always-on Router evaluates incoming work and assigns it. Each Worker does the work in its own environment, with a context isolated from the others.

The key is what happens after a subscription is in place. Suppose a Ticket needs to follow a topic in a group chat or the discussion on a pull request. The Router handles the first event and sets up the subscription. Later messages in the same Thread bypass the Router and go straight to the assigned Worker.

When the team disabled direct delivery in a comparison run, completion time barely changed. The Router made about 30% more decisions, and the number of tokens it read from cache rose from 23.23 million to 31.77 million, an increase of roughly 37%.<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup> The saving came from reducing the Router's reasoning workload.

Super-agent also separates the Ticket, which holds the state of the work, from the Mandate, which records the authority to act. The model proposes an action. Deterministic code decides whether the action is allowed.

This keeps responsibilities clear and noise low. It works particularly well when something outside the agent tells it the job is done, such as a merged pull request or a fixed bug. The ticket model is less flexible for open-ended work in personal life or business, like keeping track of what competitors are doing.

### 1.2 A single front door in Muse, Dots, Xiaodou, Today AI, and LingGuang

Most consumer products take this approach. You go to one assistant with everything. Behind the scenes, it keeps separate records, materials, and execution contexts for the things you delegate.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-004.png"><img src="/assets/blog/personal-agent-delegation/en-004.png" alt="How Muse routes messages and scheduled work." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 04. How Muse routes messages and scheduled work.</figcaption></figure>

Muse makes that separation visible in the product. You normally ask for something in the main chat and can open a side chat for a more involved topic. The two chats have to use tools to look up information in each other's context.<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup><sup><a href="https://muse.ai/blog/how-we-designed-muse">[6]</a></sup>

Each Goal has its own description, current status, and timeline of updates. A workspace directory holds plans, notes, and deliverables. The structure of exported Muse data suggests that each root Goal can also have an agent assigned to do the work and a session to hold its context.

Marking a Goal active won't start another round of work on its own.<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup> When a scheduled job comes due, it either dispatches a background Worker or hands a task back to the main agent. The result goes to the main chat or a side chat.

Muse's skill instructions include a strict rule against running the creation flow again for an existing goal. Doing so would send a goal already in progress back through the initial interview. Creating a record and following up on it are separate operations.

OpenAI Dots takes a similar approach.<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup><sup><a href="https://openai.com/index/bringing-dots-to-more-people-in-chatgpt">[8]</a></sup> The main chat coordinates the work. Each activity has its own working session and execution context. In addition to responding to scheduled jobs and plugin webhooks, a Dot can decide when to pause and resume, and can use read-only tools to research a topic in the background.<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup>

The open-source nanoMuse project,<sup><a href="https://github.com/nano-muse/nanoMuse">[9]</a></sup> Doubao's Xiaodou, Ant Group's LingGuang, and Today AI fit this pattern too.

Xiaodou connects to Feishu, calendar and health apps, among others. It can turn Feishu documents into a pre-meeting checklist and tell you when something changes.<sup><a href="https://www.doubao.com/xiaodou">[10]</a></sup> LingGuang 2.0 can keep checking fares after you've booked a flight and alert you to a price drop.<sup><a href="https://www.antgroup.com/news-media/press-releases/1793088000000">[11]</a></sup> Today AI first asks what you'd like it to watch and then follows up.<sup><a href="https://www.today.ai">[12]</a></sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-005.png"><img src="/assets/blog/personal-agent-delegation/en-005.png" alt="Five products that give users a single point of contact. This illustration recreates the original screens with abbreviated English translations." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 05. Five products that give users a single point of contact. This illustration recreates the original screens with abbreviated English translations.</figcaption></figure>

The difficulty is coordination. When multiple goals, side chats, and files all meet in the main chat, the system first has to identify which one you mean. Only then can it load the right context.

The Dots section of OpenAI's GPT-6 Astra system card reports what happened when the number of unrelated tasks interleaved in a single persistent environment doubled from five to ten. The share of cases flagged for moderate boundary violations rose from 8.6% to 19.7%.<sup><a href="https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots">[13]</a></sup> Examples included carrying information into an unrelated task and editing the wrong shared document.

### 1.3 A roster of specialists in Grok Bot, Tobs, and Linger

The third approach gives you a team of bots with distinct responsibilities.

Grok Bot's sidebar lists the members of that team. A Primary Bot handles incoming requests. Specialists cover finance, travel, research, and other areas. External messages and scheduled tasks reach the Primary Bot first, which hands them off by responsibility. Each bot keeps its own context, and the bots share some memory and a cloud computer.<sup><a href="https://docs.x.ai/grok-bot">[14]</a></sup> The open-source Tobs project uses a similar design.<sup><a href="https://github.com/BotHarness/DeepSeekBot">[15]</a></sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-006.png"><img src="/assets/blog/personal-agent-delegation/en-006.png" alt="Grok Bot routes messages according to each bot&#x27;s role." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 06. Grok Bot routes messages according to each bot&#x27;s role.</figcaption></figure>

Linger is an open-source implementation that runs entirely on a local computer. Several agents share that machine. They maintain shared memory in a Personal Wiki with pages for customers, contacts, projects, and topics.<sup><a href="https://github.com/simplexai-labs/linger">[16]</a></sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-007.jpg"><img src="/assets/blog/personal-agent-delegation/en-007.jpg" alt="Several Linger agents sharing one local computer." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 07. Several Linger agents sharing one local computer.</figcaption></figure>

This arrangement draws the clearest lines between domains. Finance stays with finance, travel with travel. The person using the system has to draw and maintain those lines. If several bots write to shared memory and nobody cleans it up, old rules and new decisions sit side by side. Keyword matches and the point where the context window cuts off can determine which one a model sees.

### 1.4 One session per Goal in hi harness

The fourth approach pairs each Goal with a dedicated session. [hi harness](https://github.com/hi-harness/hi-harness) is an open-source project that turns a harness you already use into a proactive personal assistant.<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup> In 1.2.0, you can delegate the work to [any of seven harnesses](/docs/runtimes.html), including Codex, Claude Code, OpenCode, OpenClaw, Pi, Antigravity, and DeepSeek Harness. hi harness adds goals, memory, event triage, and scheduling. The project provides a macOS installer, and the Windows version can be built from source.

You delegate work in the main chat. Each ongoing responsibility becomes a separate Goal with its own conversation, tasks, constraints, and progress log.

When a message arrives, a separate decision model considers what it knows about you, the goal, and progress so far. It decides whether to act now, wait for more information, or simply record the update. Work that needs attention goes to the relevant Goal Session.

Each time the harness runs, it gets the current goal, unfinished tasks, and progress to date. It can pick up where it left off. A second decision comes after the result returns to the Goal Session. **Does this warrant interrupting you?**

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-008.png"><img src="/assets/blog/personal-agent-delegation/en-008.png" alt="How hi harness routes messages to the main chat or a dedicated Goal Session." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 08. How hi harness routes messages to the main chat or a dedicated Goal Session.</figcaption></figure>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-009.png"><img src="/assets/blog/personal-agent-delegation/en-009.png" alt="Each Goal has its own conversation in the hi harness sidebar alongside the main chat." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 09. Each Goal has its own conversation in the hi harness sidebar alongside the main chat.</figcaption></figure>

### 1.5 The four approaches compared

<div role="region" tabindex="0" aria-label="Comparison of the four routing patterns" style="overflow-x:auto;max-width:100%;margin:1.4rem 0"><table class="routing-comparison"><thead><tr><th scope="col">Approach</th><th scope="col">Products</th><th scope="col">Where updates go</th><th scope="col">Strength</th><th scope="col">Trade-off</th></tr></thead><tbody><tr><th scope="row">Direct to ticket</th><td data-label="Products">DeepSeek Super-agent</td><td data-label="Where updates go">A Ticket subscribed to a Thread</td><td data-label="Strength">Filters noisy engineering streams and limits permissions</td><td data-label="Trade-off">Works best with a clear external finish line</td></tr><tr><th scope="row">Single front door</th><td data-label="Products">Meta Muse, nanoMuse, OpenAI Dots, Xiaodou, Today AI, LingGuang</td><td data-label="Where updates go">The main chat coordinates separate records and working contexts</td><td data-label="Strength">Easy to start and follow up across days</td><td data-label="Trade-off">Interleaved tasks can blur boundaries in the main chat</td></tr><tr><th scope="row">Roster of specialists</th><td data-label="Products">Grok Bot, Tobs, Linger</td><td data-label="Where updates go">A bot assigned to a role</td><td data-label="Strength">Isolates domains and builds memory over time</td><td data-label="Trade-off">People maintain the boundaries, and shared memory can accumulate conflicting facts</td></tr><tr><th scope="row">Goal Sessions</th><td data-label="Products">hi harness</td><td data-label="Where updates go">One persistent session per Goal</td><td data-label="Strength">Handles several open-ended responsibilities in parallel</td><td data-label="Trade-off">Requires explicit decisions about creation, overlap, lifecycle, and cleanup</td></tr></tbody></table></div>

The first three approaches sidestep some complexity through the structure of a ticket, the coordination of a main chat, or a division of labor defined by the user. Routing directly to a Goal Session puts all four design questions squarely in front of us.

## 2 How a Goal Session works

The approach in section 1.4 is worth a closer look because it handles a fairly general situation. There's no obvious finish line like a closed ticket, and the user doesn't have to decide in advance how to divide the work among specialists.

### 2.1 Three ways work can move forward

“Keep an eye on this for me” sounds like a request for event-driven behavior. An incoming event is only one of three reasons to resume work.

- **Something changes elsewhere.** Tell me when someone replies to an email, or update the code when a new review comment lands on a pull request. Event streams and webhooks can carry these updates.
- **It's time to check.** Summarize project risks every Monday, tell me when a fare drops, or remind me two days before a deadline. When the source doesn't push those updates, the system has to check on a schedule or poll for changes.
- **There's time to explore.** Nothing new has arrived and nothing is due. An agent could use spare time to gather background material for tomorrow's presentation. The read-only research that Dots can initiate is another example.<sup><a href="https://flaviocopes.com/openai-dots/">[7]</a></sup>

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-010.png"><img src="/assets/blog/personal-agent-delegation/en-010.png" alt="Events, scheduled checks, and idle-time research can all feed the same goal." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 10. Events, scheduled checks, and idle-time research can all feed the same goal.</figcaption></figure>

### 2.2 Filtering, holding, and waking up

All three face the same mismatch. Information keeps arriving, but there's only so much of it a system or a person can handle. Put every message, email, and scheduled check into one chat and the context fills up. The model starts losing track of what belongs together. Start a new chat for each message and the user has to piece the story together across a dozen windows.

In the DeepSeek team's observation, one person can usually keep up with only three to five active sessions at a time.<sup><a href="https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg">[3]</a></sup>

A Goal Session gives each goal a conversation that persists over time. In engineering terms, it's a stateful consumer that filters incoming information against the user's intent.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-011.png"><img src="/assets/blog/personal-agent-delegation/en-011.png" alt="A Goal Session filters a noisy stream so that only selected decisions and updates need human attention." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 11. A Goal Session filters a noisy stream so that only selected decisions and updates need human attention.</figcaption></figure>

Incoming information first passes through inexpensive rules. A decision layer then chooses one of three outcomes for each active Goal.

- **Record.** Discard most noise. Save anything worth retaining without interrupting anyone.
- **Wait.** The information matters to a goal, but there isn't enough to act on yet. Put it in that goal's inbox.
- **Do.** Once enough evidence has accumulated, or the time is right, wake the goal's execution environment and process the pending information together.

A brief update goes to the main chat when there's real progress, a decision to make, or work for the user to review.

Two diagrams in the hi harness repository show different parts of this process.<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup>

The first shows how work advances. A user request, an external event, and a scheduled check can each wake the harness. Every run reads and updates the same persistent goal state, so progress accumulates across days.

The second shows how the system decides what to do. Events from Gmail, Feishu, DingTalk, and system notifications reach a separate decision model. It considers the user, the goal, and the current state of the work before choosing `do` (wake the session), `wait` (hold for more information), or `record` (save the event).

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-012.png"><img src="/assets/blog/personal-agent-delegation/en-012.png" alt="The hi harness diagrams show how a Goal advances across runs and how the system evaluates incoming events." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 12. The hi harness diagrams show how a Goal advances across runs and how the system evaluates incoming events.</figcaption></figure>

### 2.3 What waiting buys you

Starting an agent loop for every new event gets expensive. For work that can wait, the system can hold updates for the next scheduled batch. If something urgent arrives in the meantime, it can start early and process the backlog in the same run.

Choosing `wait` is a scheduling decision. How much latency is acceptable in exchange for fewer runs? The urgency of the work determines both the length of the delay and what should cut it short.

The November 2026 paper _Prospective Memory for Proactive LLM Agents_ highlights another risk.<sup><a href="https://arxiv.org/abs/2611.05731">[18]</a></sup> Some of the models the researchers tested performed worse with a conventional memory system than they did without one.

The researchers observed that a model could mistake a connection to an existing memory for a reason to act immediately. That can lead it to move too soon. The scheduler has to decide whether it's worth starting a run now. Once awake, the agent still has to decide whether it should do anything.

That leaves four questions about the Goal itself. When should one be created? What happens when responsibilities overlap? What belongs inside a Goal? How do we clean up the ones we no longer need?

## 3 Four design questions for Goals

### 3.1 When should a Goal be created, and who gets to decide?

It's tempting to make the agent as eager as possible. Someone casually says, “Check flights for me next week,” and the agent creates a Goal. It spots a bill in their email and quietly creates another. Within two weeks, the user could have thirty or forty dormant goals on the list.

Storing a goal record costs very little. The expense comes from the decisions that follow. Every active Goal gives the system another candidate to check against each incoming event and another potential reason to wake up in the background.

**Anyone should be able to propose a Goal. The person delegating the work should decide whether to activate it.**

People can make suggestions directly. An agent can also spot recurring commitments in chats, emails, and meeting notes and put them in a list of proposals. Meta Muse calls these suggestions Ideas. A person picks one to start work. Goals serve a different purpose, keeping track of progress.<sup><a href="https://muse.ai/blog/how-we-designed-muse">[6]</a></sup>

Activating a Goal commits the system to two things. The goal gets a standing place in the routing process, so future events will be checked against it. The agent also gets a defined scope and the permissions to keep working within it.

“Keep an eye on this” expresses an intention. The triggers and permissions still need to be agreed on.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-013.png"><img src="/assets/blog/personal-agent-delegation/en-013.png" alt="Anyone can suggest a Goal. Activation requires a separate decision." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 13. Anyone can suggest a Goal. Activation requires a separate decision.</figcaption></figure>

Three checks help decide whether a proposal merits a Goal.

1. **Time horizon.** If the request can be completed in this conversation, handle it as an ordinary Task. It doesn't need a permanent place in routing.
2. **Readiness.** Are the information sources, permissions, and acceptance criteria clear and available? If an essential source is missing or the scope is vague, keep the proposal in draft while you fill the gaps. An empty Goal will keep consuming resources in the meantime.
3. **Attention budget.** How many Goals is this person already tracking? Before quietly adding a fifteenth, ask whether it could replace one that hasn't moved in two weeks.

### 3.2 Do Goals need mutually exclusive responsibilities?

Anyone with a background in consulting or systems modeling may be tempted to make the boundaries MECE, short for _mutually exclusive and collectively exhaustive_. Under that rule, each incoming message would match exactly one Goal.

For a personal assistant, strict separation on the input side would be difficult to enforce and would serve little purpose. Real events originate wherever something happens. People organize goals around the outcomes they want and the things they care about.

Suppose your manager writes in a group chat that Friday's release has moved to next Wednesday. Your “Q4 release” Goal needs to update a milestone. Your “Calendar and travel” Goal needs to reschedule a conflicting meeting on Wednesday. Forcing the message into one bucket would lose information.

**Several Goals can read the same event. Each external action needs a single owner.**

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-014.png"><img src="/assets/blog/personal-agent-delegation/en-014.png" alt="One event can inform several Goals. The system consolidates external actions and notifications before they go out." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 14. One event can inform several Goals. The system consolidates external actions and notifications before they go out.</figcaption></figure>

On the read side, overlap is useful. Store the source event once and route it to every relevant Goal Session. Each can interpret it from its own perspective without disrupting the others.

On the write side, including anything that interrupts a person, exclusivity matters. Both Goals can see the delay. They shouldn't each email a colleague to confirm it or send identical reminders to the main chat a minute apart.

Give each external change one owner. Combine reports to the user in the main chat or inbox.

In hi harness, a separate notification gate decides what reaches the user.<sup><a href="https://github.com/hi-harness/hi-harness">[17]</a></sup> A content review checks whether a proposed update is useful, new, relevant, and supported by evidence. A delivery policy then considers the user's current state, quiet hours, cooldown periods, and notification budget. It can send a notification now, defer it, show it only in the app, or suppress it.

This is where duplicate, stale, and already resolved updates get filtered out.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-015.png"><img src="/assets/blog/personal-agent-delegation/en-015.png" alt="How hi harness reviews a proposed notification and decides when or whether to deliver it." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 15. How hi harness reviews a proposed notification and decides when or whether to deliver it.</figcaption></figure>

Harrison Chase and the team at Actively AI describe a revealing mistake in _Goal Engineering_.<sup><a href="https://www.langchain.com/blog/goal-engineering">[19]</a></sup> They initially created a Goal Agent for each customer. It was an intuitive way to give every agent a distinct scope, but it made the sales team's work awkward.

Each customer agent had only a handful of items to review at any one time. Salespeople kept switching between customers, and lessons learned with one account rarely made it to the next.

Their second design had two layers. Background agents gathered facts about each customer. The work of moving accounts forward was organized across customers by sales motion, such as outbound prospecting or early-stage follow-up. A salesperson could review a batch of similar tasks together and give feedback that improved the whole motion.

The same principle applies to personal assistants. A useful boundary follows how often and in what groups a person reviews work and gives feedback. Put common facts in shared memory. Give a Goal its own responsibility only where progress needs to be tracked independently.

### 3.3 What belongs in a Goal, and where can it go wrong?

A Goal needs at least four things in the code and the database.

- **Working material.** Keep evidence from the original events, lightweight Tasks, an append-only progress log, and the workspace notes and deliverables. If the chat transcript is the only record, compressing context or switching models can erase the history of the work.
- **Boundaries.** Record the goal description, operating rules, permissions, and type. An outcome goal such as shipping a release has a finish line. An ongoing goal such as exercising every week doesn't. Without clear boundaries, the agent can overstep its authority or try to assign a percentage complete to an ongoing commitment.
- **A way to resume work.** External events, scheduled checks, and idle-time exploration can each lead to a separately dispatched Run. Muse illustrates a subtle point here. An active Goal doesn't produce its own next run.<sup><a href="https://www.cybergarage.org/blog/muse-persistent-agent-harness">[5]</a></sup> Keeping triggers separate from goal state lets you pause a schedule, rate-limit it independently, or use a different model on the next Run.
- **A way to judge the result.** Define acceptance criteria (`doneWhen`) or give the user a place to provide feedback. Otherwise an outcome goal has no clear stopping point and an ongoing goal can invite gaming the metric. An agent could “eliminate every bug” by deleting the code.

Here's how those pieces show up in the hi harness interface.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-016.png"><img src="/assets/blog/personal-agent-delegation/en-016.png" alt="Rules, tasks, progress updates, and requests for approval in hi harness. These examples come from the English interface." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 16. Rules, tasks, progress updates, and requests for approval in hi harness. These examples come from the English interface.</figcaption></figure>

A Goal goes through five stages. Each has a characteristic failure mode.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-017.png"><img src="/assets/blog/personal-agent-delegation/en-017.png" alt="Five stages in the life of a Goal and the risks at each one." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 17. Five stages in the life of a Goal and the risks at each one.</figcaption></figure>

1. **Proposal and activation.** The definition is incomplete. If work starts before the scope, sources, and permissions are clear, the model has to guess what the user meant.
2. **Waiting.** A poorly chosen trigger turns relevance into a reason to act. Active means the system is still tracking a goal. The agent can spend most of that time waiting, without continually running a model or consuming tokens.
3. **Execution and review.** The work drifts beyond its original authorization as runs accumulate and other tasks intervene. The findings in OpenAI's system card illustrate this risk.<sup><a href="https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots">[13]</a></sup>
4. **Revision.** A user changes the goal in conversation, but the old plan and scheduled tasks keep running. The agent now has conflicting instructions.
5. **Archiving and reuse.** The work is complete or the user's interest has faded, yet the Goal remains active. Every new event still has to be checked against it.

### 3.4 How do you keep old goals and stale rules from piling up?

Routing and wake-ups get more expensive as the number of active Goals grows. Leave that unchecked for three months and a personal agent can get caught in a feedback loop.

Dormant Goals accumulate. The router has to consider more candidates every time. It becomes less selective, so unnecessary runs and irrelevant notifications become more frequent. People start ignoring or muting them. With less feedback, the system drifts further away from what they want.

Stale memories and rules cause a quieter problem. If the system keeps appending information without reconciling it, the preference you changed today may disappear from tomorrow's context window, leaving last month's habit in force.

We can't expect people to prune their Goals by hand on a regular basis. Here are three ways the system could help, starting with the least expensive.

<figure style="margin:2em 0"><a href="/assets/blog/personal-agent-delegation/en-018.png"><img src="/assets/blog/personal-agent-delegation/en-018.png" alt="Three ways to keep Goals useful over time. Reduce activity, consolidate what the agent learned, and ask before changing the plan." loading="lazy" decoding="async" style="display:block;width:100%;height:auto;margin:0 auto"></a><figcaption style="font-size:.88em;line-height:1.55;color:var(--soft);text-align:center;margin:.7em 0 0">Figure 18. Three ways to keep Goals useful over time. Reduce activity, consolidate what the agent learned, and ask before changing the plan.</figcaption></figure>

**Gradual decay.** If someone ignores several updates in a row, or a deadline passes with no progress, reduce the frequency of reminders. Then ask a short question such as “It looks like this has wound down. Should I put it on hold and archive it?”

Archiving removes the Goal from active routing while keeping its history. That frees up capacity for other goals immediately.

**Overnight consolidation.** When a Goal ends, or a user has corrected the same preference several times, the lesson shouldn't stay buried in one conversation.

Linger's Dreaming offers an example.<sup><a href="https://github.com/simplexai-labs/linger">[16]</a></sup> Each night it reviews reminders sent earlier in the day and how the user responded. If the user twice says they don't want a particular kind of reminder, the system can turn that feedback into a rule to stay quiet about it. “Too late” becomes a rule about when to send it. Once recorded as a rule, a Skill, or a shared wiki entry, that lesson is available to new Goals.

**Explicit revision.** When circumstances change enough to invalidate a plan, the system should propose a revision. It might split a Goal in two, merge overlapping Goals, or put forward a new version of the plan. The change should take effect only after the user approves it.

The old progress and supporting evidence stay on an append-only timeline, so the user can always see why a decision made sense at the time.

## 4 What makes an agent worth keeping?

Throughout 2026, personal agent teams have competed on model capability, the speed of their cloud computers, and the number of apps they connect to. Other factors may matter more to someone deciding whether to open the product again on day 30.

The model sets the ceiling on what an agent can do while you're watching.

When you close your laptop, the design of the goal system determines whether you have a partner you can count on to follow through or a steady stream of interruptions.

## 5 References

1. [Sensor Tower download figures, reported by TechCrunch, “Meta’s Muse hits 10M US downloads in 40 days,” October 20, 2026](https://techcrunch.com/2026/10/20/metas-muse-hits-10m-u-s-downloads-in-40-days-a-milestone-reached-by-only-11-other-apps/)
2. [Siana Marketing, “Muse Usage Statistics: November 2026”](https://www.sianamarketing.com/resources/meta-muse-usage-statistics)
3. [DeepSeek Harness team, “Designing Super-agent: Toward a More Autonomous Agent System,” October 31, 2026 (in Chinese)](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)
4. [DeepSeek Harness team, Super-agent research prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)
5. [CyberGarage, “Inside a Persistent AI Agent: Reading MUSE Through Its Harness”](https://www.cybergarage.org/blog/muse-persistent-agent-harness)
6. [Mona Sarantakos and Christine Awad, Meta, “How We Designed Muse,” September 8, 2026](https://muse.ai/blog/how-we-designed-muse)
7. [Flavio Copes, “A deep dive into OpenAI dots”](https://flaviocopes.com/openai-dots/)
8. [OpenAI, “Bringing dots to more people in ChatGPT,” December 2, 2026](https://openai.com/index/bringing-dots-to-more-people-in-chatgpt)
9. [nanoMuse source repository](https://github.com/nano-muse/nanoMuse)
10. [Doubao, Xiaodou product page (in Chinese)](https://www.doubao.com/xiaodou)
11. [Ant Group, announcement of LingGuang 2.0, October 27, 2026 (in Chinese)](https://www.antgroup.com/news-media/press-releases/1793088000000)
12. [Today AI product page](https://www.today.ai)
13. [OpenAI, GPT-6 Astra System Card, section on Dots](https://deploymentsafety.openai.com/gpt-6-astra/monitorability-for-dots)
14. [xAI, Grok Bot documentation](https://docs.x.ai/grok-bot)
15. [Tobs (DeepSeek Bot) source repository](https://github.com/BotHarness/DeepSeekBot)
16. [Linger documentation and source code](https://github.com/simplexai-labs/linger)
17. [hi harness source repository](https://github.com/hi-harness/hi-harness)
18. [Bei et al., “Prospective Memory for Proactive LLM Agents,” arXiv:2611.05731](https://arxiv.org/abs/2611.05731)
19. [Harrison Chase, Mihir Garimella and Anshul Gupta, “Goal Engineering,” LangChain Blog, November 14, 2026](https://www.langchain.com/blog/goal-engineering)
