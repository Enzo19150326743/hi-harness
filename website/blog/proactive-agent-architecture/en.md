![What happens between chats?](/assets/blog/proactive-agent-architecture/en-00.png)

## What used to limit personal productivity?

Before AI tools became widely available, **individual capability** and **limited time** were the two main constraints on personal productivity.

1. **Individual capability.** No one can be good at everything.

2. **Limited time.** Even someone skilled in product development, engineering, algorithms, and evaluation has only 24 hours a day. There is no way to get everything done.

Specialization and teamwork help ease both constraints. Team members complement each other's expertise, while relatively independent tasks can be carried out in parallel.

Dividing work also introduces coordination costs. Tasks have dependencies, and progress on one task may change the priorities and schedules of others. Someone needs to break down goals, track progress, and adjust assignments and plans as things change. These are the primary responsibilities of a **coordinator**.

## What are the new bottlenecks?

As AI becomes more widespread, the idea of a **solo operator** is gaining traction. With AI, one person can now accomplish work that previously required a team.

- **Individual capability.** AI enables one person to take on more work across different disciplines.

- **Limited time.** Multiple agents can execute tasks in parallel, allowing one person to accomplish more in the same amount of time. Where we once coordinated work among team members, we now also need to assign tasks to different agents and track their progress.

From this perspective, today's solo operators have also taken on the responsibilities of the coordinator described earlier.

So **what are the new productivity bottlenecks for solo operators?**

Frequent AI users may recognize this experience. We can do more, but we also have more things to keep track of. I used to focus on one task at a time. Now I have several agents working simultaneously, and I still need to decide how to divide the work, check their progress, and determine whether their results are usable.

We see three main bottlenecks.

1. **Attention.** Tasks can run in parallel, but every time we return to one, we need to spend time figuring out where things stand. Switching back and forth comes at a considerable cost.

2. **Verification.** Determining whether AI-generated results are usable and trustworthy often takes considerable effort. The easier it becomes to generate results, the more important clear criteria and verifiable evidence become. Otherwise, we have to check every result from scratch.

3. **Communication.** Even after AI finishes a task, people still need to talk to each other. Colleagues on different teams or at different levels of an organization have different context and different ways of working. Communication across teams and organizations still takes time.

## What can a Proactive Agent solve?

Of these three bottlenecks, a Proactive Agent primarily addresses **attention**. It can continuously follow up on multiple workstreams on behalf of a solo operator, reducing the need to switch between tasks.

We have traditionally used tools like Codex and Cowork as **reactive Work Agents**. A person initiates a task, and the agent executes it. Work can span multiple turns within a single **session**, continue across several sessions in the same project, or proceed in parallel.

I can delegate tasks to an agent, but I still have to track their progress myself. I need to remember which task is waiting for a colleague's reply, which is waiting for test results, and which session to return to when something changes. With several tasks underway, following up alone takes considerable effort.

We call an agent that continuously follows up on user-defined goals and proactively moves tasks forward a **Proactive Agent**.

In the design of hi harness, the Proactive Agent is a more fundamental concept. Both the **Personal Agent (PA, a personal assistant) and the Super Agent** are higher-level implementations built on this idea.

When I delegate something to a PA, we agree on what it can do independently and what requires my approval. The PA handles routine follow-ups, allowing me to focus on matters that genuinely require my judgment.

Suppose I’m a developer on call this week. I’m also evaluating a new technology.

During a meeting, I promise to send everyone an outline for the investigation afterward. Halfway through writing it, someone reports an issue in a user group chat, followed shortly by a service alert. I have to put my current work aside and investigate. By the time I have dealt with those issues, I need to reread the outline from the beginning to remember where I left off. On a busy day, I might even forget that I promised to send it.

With a PA, I can have it follow up on user group chats, direct messages, and service alerts. It can also track action items assigned to me during meetings and tasks I have delegated to colleagues.

**First, consider the on-call work.** While I am still dealing with another issue, a user reports in the group chat that an export has failed, and the monitoring system reports an API timeout. By the time I am available, the PA has already investigated the cause using both the alert and the user report, proposed a fix, and perhaps even prepared a patch.

It also tells me, "The original request succeeds with the patch applied. Bulk exports haven't been tested yet." I can review the code changes, test bulk exports, and use the code review (CR) results to decide whether the fix is ready for deployment.

**Now consider the technical investigation.** During a meeting, I take on an investigation into retrieval technologies and assign two different approaches to two colleagues. By the end of the meeting, the PA has already prepared a report outline based on the discussion and sent it to me in a direct message. I review it, add a few metrics for comparison, and send the outline to my colleagues.

A few days later, one colleague mentions me in a research document, while the other sends their findings in a direct message. When I reopen the original report, the PA has already organized both sets of findings according to the outline and identified the differences between the two approaches. Approach A supports offline retrieval, while approach B is faster to integrate. Once I verify both sets of conclusions and add my recommendation, the report is nearly complete.

The PA handles the work and keeps track of it for me. When I have several things underway, I can spend less time switching contexts and more time on **verification and decisions**.

![A goal stays active between runs. Both scheduled checks and new events can trigger work.](/assets/blog/proactive-agent-architecture/en-32.webp)

## Overall architecture

hi harness is our first open-source Personal Agent built around the concept of a **Proactive Agent**. It has three core characteristics.

1. **Proactive.** You don't need to keep prompting it to work. Once you define a goal, it proactively follows up and moves tasks forward.

2. **Continuous Follow-up.** hi harness can follow up on the same Goal for days or months, until the goal is achieved or you explicitly close it.

3. **Cross Harness.** hi harness can invoke native harnesses such as Codex, OpenClaw, and DeepSeek Harness (DSH). Once you connect the tools you normally use, you can delegate long-term goals to your Personal Agent.

A key architectural decision is to **manage goal state independently of individual runs**. They have different lifecycles. Even after a run ends, the system needs to retain its progress, wait for subsequent events, and schedule the next run when the necessary conditions are met.

The three parts of hi harness are the client, the Runtime Service, and the Executor Runtime.

![Events can reach Main Chat or an individual Goal Session. A shared adapter connects sessions to harnesses.](/assets/blog/proactive-agent-architecture/en-40.png)

The **Client** provides interfaces for conversations, goal management, progress tracking, approvals, and harness configuration. It also integrates with the device's system permissions. Desktop, mobile, and web applications can all serve as clients.

The **Runtime Service** receives requests, manages sessions and goals, schedules runs, and stores results. It communicates with clients over HTTP and WebSocket and can run alongside the desktop client or be deployed independently.

The Runtime Service is further divided into four layers.

- The **access layer** handles three types of input. The Gateway receives client requests. The Scheduler wakes the appropriate sessions at scheduled times. The Event Center receives external events and determines their relevance, when to process them, and where to route them.

- The **session layer** separates user communication from goal follow-ups. Main Chat serves as the unified interface for communicating with the user and coordinating multiple goals. Each Goal has a corresponding Goal Session responsible for continuously following up on it. Main Chat and individual Goal Sessions maintain their own contexts.
  - Main Chat delegates work or passes user decisions to Goal Sessions through goals_advance. External events that have already been matched to a goal can also be routed directly to its Goal Session.

  - A Goal Session initiates one or more runs based on task progress and records their results. When it needs to report progress or request a user decision, it communicates with Main Chat through goals_notify.

- The **Context layer** selects relevant memories, conversation history, goal progress, and events for the current run, together with the necessary Skills and available Tools.

- The **Runtime Adapter** exposes a unified execution interface to the upper layers and connects to the native protocols of different harnesses through Drivers.

The **Executor Runtime** consists of harnesses such as Codex, DSH, and OpenClaw running on the service host. Each harness performs operations within its own native sessions and returns progress and results to the Runtime Service.

hi harness also provides supporting modules such as side chats, a desktop pet, plugins, storage, and command-line tools (CLI).

## Following a GitHub issue through to a merge and regression testing

Let's use ongoing maintenance of an open-source GitHub repository as an example to illustrate how a single external event can trigger multiple runs while preserving human decision-making authority throughout the process.

A maintainer creates a long-term goal called "hi harness community maintenance" for their personal assistant, hi bot, with the following instructions.

> Follow up on newly opened issues and submitted pull requests (PRs) in the repository.
>
> You can reply to new issues directly and ask the reporter for more information when necessary. Fix minor bugs directly. For bugs with a significant impact, first explain the scope of the impact and the proposed fix. For new features, first assess their value and implementation scope. Both types of work require my approval before development begins.
>
> Review newly submitted PRs and provide review feedback. I will decide whether to merge them. Continue following up on regression tests after merging.

This example requires access to GitHub issue and PR events, such as through the Composio channel plugin to subscribe to repository activity. Replying to issues, submitting PRs, and checking CI results also require configuring the harness with the GitHub CLI or other available tools and granting the appropriate repository permissions. Running tests requires a properly configured project environment.

For illustration, assume that the older version currently being maintained does not yet support installing plugins independently. Under the instructions above, independent plugin installation is a new feature that requires an initial assessment and the maintainer's approval of its scope.

| Stage                | What carries over                                                         |
| -------------------- | ------------------------------------------------------------------------- |
| First run            | The findings and the proposed scope of npm installation support.          |
| Waiting for approval | The maintenance goal and the open task, with no harness running.          |
| Second run           | The original issue, the findings, and the scope the maintainer approved.  |
| After the merge      | The task stays open until regression tests pass. The goal remains active. |

1. **Receive the issue.** A user requests the ability to install plugins independently so that adding a plugin no longer requires modifying the repository's source code.

2. **Match the goal.** The Event Center determines that the event requires action and routes it to the Goal Session for "hi harness community maintenance".

3. **Associate the task.** The Goal Session checks whether an existing task addresses the same request. If one exists, the new issue is associated with that task. In this example, no related task exists, so a new one is created.

4. **First run to investigate the request.** Within a Run Session, hi bot examines the plugin installation entry points and loading logic, confirms the limitations, and replies to the reporter in the issue. The Goal Session records the findings and uses goals_notify to send Main Chat a proposal to support npm-based installation in the initial implementation, requesting the maintainer's approval.

5. **The maintainer approves the scope.** The maintainer receives a notification from the desktop pet and confirms in Main Chat, "Support npm installation first. Leave the plugin marketplace out of this release."

6. **Resume the task.** Main Chat passes the decision back to the original Goal Session through goals_advance. The Goal Session schedules a second run based on the approved scope.

7. **Second run to implement the feature.** The Runtime Service assembles the original issue, investigation findings, and approved scope into the context for this run, then invokes the harness through the Runtime Adapter. The harness implements the feature, runs tests, submits a PR, and returns the results.

8. **The maintainer reviews the PR.** The Goal Session updates the action item's status to "Awaiting review" and reports the code changes, test results, and review recommendations through Main Chat. The maintainer checks the implementation scope and test coverage before deciding whether to merge the PR.

9. **Follow up on post-merge regression testing.** If the regression tests pass, hi bot reports the outcome in the issue and marks the task as complete. If they fail, it reports the reproduction steps and impact to the maintainer and continues following up.

Throughout this process, **goals, tasks, and runs each have their own lifecycle**. Investigating the request and implementing the feature are two separate runs serving the same task. While waiting for the maintainer's approval, the first run has already ended, but the task remains open. Once the regression tests pass, the task is complete, while the community maintenance goal remains active.

Here are four excerpts from hi bot’s maintenance notes, translated from Chinese. They refer to different pull requests.

| Record   | What hi bot reported                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------- |
| PR #373  | hi bot recommended reading each long article only once and adding regression tests.                      |
| PR #359  | No clear issues found in this review, so no comment was posted. The mobile build remains unverified.     |
| Dec 9–11 | Three batches of PRs were tracked under the same goal, with follow-up review progress recorded by batch. |
| PR #291  | The fix was merged and core CI checks passed. A new round of main branch checks is still underway.       |

## Key modules

The workflow above raises two questions that need to be handled separately. **When does the user need to step in? When should the system resume work?** The former determines which information deserves the user's attention, while the latter determines which changes are sufficient to move a task forward. An event can trigger a background run without interrupting the user at any point.

### Proactive conversations and notifications

Main Chat serves as the unified interface for ongoing interaction between the user and hi harness. Users can chat directly within the application or send direct messages from connected instant messaging (IM) tools through Channel Plugins. Both channels connect to Main Chat.

![Main Chat and side chats in the desktop client.](/assets/blog/proactive-agent-architecture/en-77.webp)

Main Chat needs to maintain conversational continuity while coordinating multiple goals. If every task runs within Main Chat, time-consuming operations will block subsequent interactions, and large volumes of intermediate results will make it harder for users to identify important developments.

To address this, hi harness provides two ways to respond.

- **Background delegation.** Tasks associated with existing goals are handled by their corresponding Goal Sessions. Ad hoc investigations can be delegated to a Subagent. While these tasks run in the background, Main Chat remains available to respond to other user requests.

- **Progress updates during a run.** For tasks handled directly by Main Chat, request_output can be called to return confirmed progress before the final result is ready. Users can see where things stand without waiting for the entire run to finish.

| Who handles the work?        | What the user sees                                                               |
| ---------------------------- | -------------------------------------------------------------------------------- |
| A Goal Session or a subagent | Main Chat remains available while work continues in the background.              |
| Main Chat                    | It can use `request_output` to share confirmed progress before the run finishes. |

Background execution keeps Main Chat available, but it also introduces another potential source of distraction. If every task update triggers a notification, users still have to switch their attention frequently.

For this reason, **reporting progress from a Goal Session to Main Chat and sending a notification to the user are two independent steps.** The Notification Center evaluates candidate messages at two levels.

1. **Content review.** Determine whether a message is worth delivering based on its relevance, new information, and supporting evidence. Duplicate, outdated, or already addressed information can be filtered out.

2. **Delivery policy.** Based on the user's status, do-not-disturb hours, notification intervals, and notification limits, decide whether to notify the user immediately, delay the notification, or simply retain a record within the application.

![The notification system reviews content and applies delivery rules before deciding whether to alert the user.](/assets/blog/proactive-agent-architecture/en-88.png)

### Event awareness and proactive decision-making

External events are an important input for proactive goal follow-ups in hi harness. The system connects to sources such as Gmail, Feishu, DingTalk, and macOS system notifications through channel plugins and connectors. The Event Center handles these events centrally.

The Event Center's decision model considers the user's areas of interest, goals, and existing progress to determine how an event relates to ongoing work. There are three possible decisions.

1. **Record.** Save the event without triggering a run.

2. **Wait.** The event is relevant to a goal, so it is kept in the corresponding session's inbox. It will be processed together with a subsequent event that triggers a run in the same session.

3. **Execute (do).** The available information is sufficient to move the work forward, so the relevant session is awakened. The system typically uses a large language model (LLM) to determine which Goal Session should receive the event or whether it should go directly to Main Chat.

The challenge with event processing is that the volume of incoming messages often far exceeds the number of occasions that require action. If every message triggers a separate LLM call, background inference costs will grow with message volume even when the actual workload remains unchanged.

hi harness primarily uses five techniques to control costs.

- **Rule-based filtering first.** Events are filtered at the channel level based on subscription scope, monitoring rules, and mute policies, and duplicates are removed. Group chat messages can be matched against criteria such as @mentions, names, or email addresses. Once a match is found, the relevant surrounding conversation is included.

- **Event aggregation.** Consecutive messages within the same conversation over a short period are combined into a single event. This reduces model calls while preserving the full meaning of the messages.

- **Lightweight decision-making.** Deciding whether action is necessary is separated from carrying out the task. Dedicated decision services such as JEV can evaluate events individually. Alternatively, the harness used by Main Chat can periodically process events in batches within a separate session.

- **Grouping by goal.** Events from different channels may relate to the same piece of work. Routing related events to the corresponding Goal Session allows the system to reuse existing progress and context, reducing redundant inference and tool calls.

- **Dynamic aggregation windows.** Waiting longer allows more events to be combined, but also increases response latency. The system adjusts the aggregation window based on the rate of background token consumption, balancing cost against responsiveness.

![A goal spans multiple runs. The event decision can be to act, wait, or keep a record.](/assets/blog/proactive-agent-architecture/en-102.png)

### Long-term goal follow-ups and task management

Event-driven decisions determine when work should resume. For the next run to pick up where the previous one left off, the system also needs to preserve goal state.

hi harness organizes long-term work around the **Goal**. Before each run, the Goal Session reads the goal, its constraints, and existing progress. When the run finishes, the results are written back to the same Goal. While waiting for external input, the goal remains active without requiring the harness to keep running.

A Goal contains at least three types of information.

- **Context** records what has happened so far, including conversations, original events, tasks, action items, progress, and any plans or deliverables already produced.

- **Boundary** defines permitted actions, matters requiring user approval, and notification rules. For goals with a defined endpoint, the criteria for achieving them must also be agreed upon.

- **Trigger** determines when to revisit a goal and consider starting another run. Receiving a relevant message, reaching a scheduled time, discovering a new lead during idle time, or receiving results from a delegated task can all serve as triggers.

For task management, hi harness distinguishes between goals, tasks, and action items.

- A **Goal** describes the desired outcome or an ongoing responsibility, along with its constraints and overall progress.

- A **Task** is a specific piece of work defined to advance a goal. It requires a designated owner and completion criteria. The owner can be either an agent or the user.

- A **Todo** lists work that needs follow-up and shows the user who is responsible and whether it is not started, in progress, or completed.

A **Run** is an individual round of actual work. A task may span multiple runs. Determining whether a task is complete requires checking it against the agreed completion criteria.

A single Goal can have multiple triggers. Consider a weight loss plan spanning several months. Both new records submitted by the user and scheduled weekly reviews can trigger runs, and both use the same goal state.

![Several triggers can lead to the same goal. New evidence determines whether another run is useful.](/assets/blog/proactive-agent-architecture/en-116.png)

When creating the goal, the user and the PA agree on three boundaries.

1. Use only data voluntarily provided by the user. Daily check-ins are not required. Leave missing records blank.

2. Generate a brief every Sunday at 8 p.m. Shanghai time, summarizing changes, adherence to the plan, and recommended adjustments. Explain any limitations when there is insufficient data.

3. Dietary and exercise arrangements must accommodate the user's daily routine. Adjustments should be based on trends observed over several weeks and require the user's consent. Do not prescribe extreme dieting, and do not treat recommendations as a substitute for medical advice.

After the user provides information such as their height, weight, and daily routine, the PA confirms the target weight and success criteria with the user, develops a diet and exercise plan for the first week, and schedules the weekly brief.

**Message trigger.** On Wednesday, the user submits a record of that day's walk and explains that working overtime recently has disrupted their evening routine. The Goal Session updates the day's action item and records how overtime has affected the plan. Dates without records remain blank.

**Scheduled trigger.** At 8 p.m. on Sunday, the Scheduler wakes the same Goal Session. Reviewing several weeks of records, the PA finds that overtime has repeatedly disrupted evening walks and recommends moving walks to lunchtime on the affected days. The PA updates the plan after the user approves the change.

**Goal achieved.** Once the user confirms that they have reached their target weight, the PA marks the Goal as achieved and stops the associated scheduled task.

### Task execution across harnesses

Long-term goals are managed by hi harness, while individual tasks can be delegated to harnesses such as Codex and OpenClaw. Harnesses differ in how they manage sessions, their invocation protocols, available capabilities, and the events they return. If the upper layers depend directly on each harness's native interface, integrating a new harness could affect existing task scheduling logic.

To address this, we introduced the **Runtime Adapter** within the Runtime Service. The upper layers initiate operations through a unified interface, while the corresponding Driver handles protocol translation.

| Component       | Responsibility                                                  |
| --------------- | --------------------------------------------------------------- |
| Runtime Service | Checks permissions, prepares context, and schedules the run.    |
| Runtime Adapter | Checks which operations the selected harness supports.          |
| Driver          | Converts requests into native calls and normalizes the results. |

**The Runtime Service handles run scheduling.** It validates permissions, identifies the harness and native session associated with the current session, registers the run, manages connections, and prepares the context.

**The Adapter provides consistent operation semantics.** It exposes operations such as resuming, branching, and migrating sessions to the upper layers, determining their availability based on the capabilities declared by each harness. If an operation cannot be performed, it explains why to the upper layers.

**The Driver interfaces with native protocols.** It translates requests from the unified interface into operations the harness understands, then converts native run identifiers, progress events, and results into the format expected by the upper layers.

Provided that the existing protocol covers the required operations, integrating a new harness only requires implementing and registering its corresponding Driver, without changing the task logic in the upper layers.

### Memory and context

A unified invocation interface alone does not address how information carries over when switching harnesses. If user preferences, task-specific agreements, and previous progress are stored only in one harness's native session, another harness will struggle to pick up where it left off.

hi harness manages memory and context centrally within the Runtime Service. **Memory** stores information that can be reused across tasks. **Context** consists of the information and capabilities selected for the current run, with memory being one of its sources.

- **Memory generation.** Extract reusable preferences from explicit user statements, retain their original sources, and allow users to review, correct, and delete them.

- **Context assembly.** Select relevant memories, session history, goal progress, and recent events based on the current task. Agreements that apply only to the current task remain in its corresponding task context.

- **Skills and tools.** Skills describe the procedures and methods for completing a particular type of work. Tools provide specific operations that can be invoked in the current environment. The Runtime Service manages both centrally and selects the available capabilities for each run.

- **Cross-harness migration.** After switching harnesses, the Runtime Service reconstructs the context from the goal's records and checks the tools and permissions available in the new environment. Existing task progress can be reused, but permissions are determined by the actual authorizations in the new environment.

Consider a pull request review. "List unverified items first" is a reusable review preference, while "Only review the startup entry point" applies to the current PR alone. After switching harnesses, items awaiting retesting are retained. Whether those tests can be completed depends on the capabilities of the new environment.

| During a PR review                     | Where it belongs                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| “List unverified items first.”         | A reusable preference in memory.                                                                  |
| “Only review the startup entry point.” | An instruction for this PR only.                                                                  |
| A check that still needs to be rerun   | Goal progress that carries over to the next harness. Tools and permissions must be checked again. |

### Multiple clients and Relay Hub

Cross-device access and cross-harness migration address two different problems. The former allows users to access the same runtime state from multiple clients, while the latter allows different harnesses to continue working on the same task.

In hi harness, desktop, mobile, and web clients can connect to the same Runtime Service. It stores sessions, records goal progress, schedules tasks, and synchronizes results across clients.

![A phone or browser can reach the service host directly or through Relay Hub.](/assets/blog/proactive-agent-architecture/en-145.svg)

Mobile and web clients select a connection method based on the network reachability of the service host and use the corresponding pairing code for authorization.

**Direct connection.** When a client can reach the service host directly, it sends requests over HTTPS and receives messages and task progress over an encrypted WebSocket connection (WSS).

**Relay Hub connection.** When a client cannot reach the service host directly, the Hub Agent built into the Runtime Service initiates a persistent connection to the Relay Hub. The client also connects to the Relay Hub, which forwards messages in both directions. The service host does not need to expose any inbound ports.

Both connection methods use end-to-end encryption. The client encrypts requests, and SecureHost within the Runtime Service verifies the device's identity and decrypts them. The Relay Hub only forwards ciphertext. It cannot read conversations, attachments, or approval details, and it does not execute tasks.

**Whether tasks can continue running depends on the availability of the Runtime Service, the harness, and the resources required by the tasks.** The Relay Hub addresses network connectivity. If the service host goes to sleep, the relay cannot execute tasks on its behalf.

- **Deployment alongside the desktop client.** The PC serves as both the client and the service host. When the computer goes to sleep, its local Runtime Service and harnesses are suspended.

- **Independent deployment.** The Runtime Service and harnesses are deployed on an always-online server, with the PC serving only as a client. Even when the PC is shut down, the server can still receive events and continue running tasks that do not depend on that PC.

### Other features

In addition to the modules described above, hi harness provides the following capabilities.

- **Side chats.** Independent sessions for temporary work, so users do not need to create a long-term goal for every request.

- **Plugin system.** Hooks and APIs allow functionality to be extended while keeping specific business logic separate from the system core. Plugins can be installed and uninstalled.

- **Ideas.** Identify topics that may be worth following over time based on the user's memories and conversation history, and suggest potential new goals.

- **Desktop pet.** A persistent desktop interface that brings important developments and requests for decisions to the user's attention.

When multiple agents can execute tasks in parallel, personal productivity increasingly depends on how much effort it takes to coordinate those tasks. hi harness assigns responsibility for ongoing follow-ups to the Runtime Service, keeping goals active across multiple runs and allowing the system to determine when to resume work based on events and existing progress.

For a Proactive Agent, **deciding when to resume work is just as important as deciding when human involvement is necessary.** The former allows the system to continue working when the necessary conditions are met, while the latter allows users to focus their attention on verification and decision-making.

[hi harness open-source project](https://github.com/hi-harness/hi-harness)
