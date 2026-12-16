![hi harness user guide banner](/docs/assets/readme/hi-harness.png)

After we open-sourced hi harness, people started downloading it and trying it out. Two questions soon came up.

1. **I've finished setup and opened the chat window. What should I do next?**
2. **How does hi harness differ from Codex or Claude Code?**

If you've used Codex or Claude Code, chatting with hi harness should feel familiar. Getting the most out of a personal agent takes a few new habits.

In this guide you'll go from first-time setup to seeing hi harness take the initiative on a task of your own.

You can [jump straight to setup in section 3](#setup).

## 01. How does it differ from Codex?

**Think of hi harness as the layer that keeps work moving on top of harnesses such as Codex and Claude Code.**

It receives external events, decides when to act and asks the underlying harness to keep working toward the goals you set.

![A comparison of individual Codex requests and a goal that resumes on a timer or an event](/assets/blog/user-guide/harness-overview-en.webp)

## 02. A few concepts to get started

Before trying it, it helps to know about three kinds of conversations and two model configurations.

### Three kinds of conversations

- **Main Chat** is where you talk to Xiao Hai, your assistant. Use it for everyday conversation, to assign work and to receive proactive messages.
- **Side Chat** gives a particular topic a separate conversation and its own context.
- **Goal** follows a responsibility over time. It has its own context and progress record, and can be triggered by schedules or external events.

![The sidebar with Main Chat, Side Chat and Goals](/assets/blog/user-guide/conversations-en.webp)

_① Main Chat　② Side Chat　③ Goals_

### Two model configurations

- **Main Chat Model.** This handles conversation and carries out tasks. It can use a harness such as Codex that you already have.
- **Decision Model.** This decides whether an incoming external event needs attention and whether it should trigger a task.

You can configure them separately. **For your first run, you only need a working main chat model.** By default that model periodically reviews the events that have arrived.

![Main chat model and event-processing options](/assets/blog/user-guide/models-en.webp)

Let's finish setup and create the first goal that can work on its own.

<a id="setup"></a>

## 03. Install and set up hi harness

First, download hi harness from [GitHub Releases](https://github.com/hi-harness/hi-harness/releases).

There are macOS and Windows versions. On macOS you need Apple silicon and macOS 14 or later. The Windows download is currently a self-signed x64 test build.

On first launch, the setup wizard asks what the assistant should call you. Enter your nickname or keep the default.

You can use hi harness without registering an account.

![The setup wizard asks what the assistant should call you](/assets/blog/user-guide/welcome-en.webp)

### Connect your harness

If you have Codex installed and signed in on this computer, hi harness will detect it. **Select Codex to use your existing sign-in.**

You can also use Claude Code, OpenCode, OpenClaw, Pi, Antigravity, or DeepSeek Harness in 1.2.0. [Set up the one you already use](/docs/runtime-model.html).

![Available harnesses in the setup wizard](/assets/blog/user-guide/harness-setup-en.webp)

You can skip the permissions and connectors for now. Keep an available main chat model in the model settings, then choose **Save and enter**.

Try sending the assistant a message and check that the model replies.

![The assistant replies to its first message in Main Chat](/assets/blog/user-guide/first-chat-en.webp)

That finishes the basic setup. You can leave other apps disconnected and the dedicated decision model unconfigured for now.

hi harness can keep working in the background after you close its window. **Keep the device hosting the Runtime running and awake for proactive tasks to execute.**

## 04. Create your first proactive task

For this exercise we borrowed an idea shared by the creator 数字生命卡兹克. **Ask AI to write you an article every day about something you might not know yet.**

This draws on a concept in educational psychology called the **zone of proximal development**, or ZPD, proposed by psychologist Lev Vygotsky.

Some ideas are hard to grasp on your own but within reach with the right guidance. They sit just beyond what you understand today.

**Could AI introduce you to one such idea each day, on its own initiative?**

![Daily Stretch Learning in the Goals list](/assets/blog/user-guide/daily-reading-en.webp)

### Create a long-term goal

Send the following prompt in Main Chat.

> Based on what you know about me, use Vygotsky's idea of the zone of proximal development to write me one article a day that stretches my understanding.
>
> Explore things I haven't mastered yet but could understand with some guidance and thought. Look beyond my line of work. You can also draw on the natural sciences, history, philosophy or art.
>
> Adjust the topics and difficulty to my existing knowledge, interests and feedback. Use examples and connections between fields to help me think things through and keep learning.
>
> Create a long-term goal for this. Write an article every morning at 9 and notify me when it's ready.

The assistant creates a Goal and schedules the recurring task.

![The prompt to create a recurring writing goal in Main Chat](/assets/blog/user-guide/goal-prompt-en.webp)

_Sending the prompt in Main Chat._

Open the goal details to see how the assistant interpreted the request and which instructions it will follow over time.

![The daily learning goal and its instructions](/assets/blog/user-guide/goal-details-en.webp)

_Goal details for the daily learning exercise._

![The schedule set to run every morning at nine](/assets/blog/user-guide/schedule-en.webp)

_The daily schedule._

**At the scheduled time the assistant starts exploring a topic, finishes the article and sends you the result.**

![The English demo’s first article, “Why a Map Is Never the Territory”](/assets/blog/user-guide/first-article-en.webp)

<details>
<summary>Read the article on survivorship bias from the Chinese demo (English translation)</summary>

### Why would you add armor where you see fewer bullet holes?

During World War II, Allied engineers examined aircraft returning from missions and found many bullet holes in the wings and fuselage. It seemed reasonable to give those areas more armor. That's where the planes appeared most likely to be hit.

Statistician Abraham Wald suggested giving priority to the areas where the engineers saw almost no bullet holes.

#### Which planes could the engineers see?

They were looking at planes that had made it back. A plane hit in a wing or the fuselage still had a chance to return. A plane damaged near its engine or cockpit might never make it home to be counted.

An area with many holes might be one where a plane could survive a hit. The most vulnerable areas could look untouched precisely because the damaged planes were missing from the sample.

Imagine studying learning techniques by interviewing only people who passed an exam. You'd find out what successful students did, but you'd miss the ones who tried the same things and failed. The outcome itself can determine who makes it into your sample.

#### Why is this bias so easy to miss?

We look for patterns in the examples in front of us and overlook the ones that never came into view. Statisticians call this survivorship bias. Observing only the cases that remain can lead us to draw the wrong conclusion about what contributed to success or failure.

The evidence we can see still matters. It helps to ask one more question. Which cases are missing, and why?

If you listen only to successful entrepreneurs, you miss people who made similar choices and failed. If you only read study tips from high-scoring students, you may miss whom those methods failed to help. If you only read reviews of products still on sale, you miss the ones that have disappeared from the platform.

#### A small exercise

Suppose you want to know whether getting up early every day improves productivity. You interview early risers who are happy to share their experiences. Alongside asking what they do, what other people or data would you look for?

Consider who might be missing from the survey because things didn't work out for them.

Spotting that gap takes you from collecting more examples to asking how the examples were selected. That habit helps when you're looking at data or weighing someone else's advice.

That's your first sample article. How did the difficulty and length feel to you?

</details>

When you finish reading, tell the assistant what you thought so it can adjust the goal.

This is a basic way to use hi harness. **Give it something worth doing over time and let it keep working on it for you.**

## 05. Let the assistant notice external changes

You might be wondering about the last example. **Couldn't you get the same result by putting Codex on a timer?**

That's a good question to ask as you explore what it means for an agent to be proactive.

A schedule takes care of plenty of everyday tasks. Sometimes, though, you want work to begin as soon as something happens. A pull request might open on GitHub, or an email relating to your work might arrive.

This is where connectors come in.

### Connect an external app

Open **Settings → Connectors** and add a connection.

hi harness can connect to apps such as GitHub and Gmail through Composio. Choose an app and follow the authorization steps in your browser.

![The GitHub connection in connector settings](/assets/blog/user-guide/connectors-en.webp)

For GitHub, once you've authorized your Composio project and GitHub account, the connectors page will show the connection.

![GitHub connection confirmation](/assets/blog/user-guide/github-connected-en.webp)

### Subscribe to events you care about

**Once you've connected an app, tell the assistant which changes to watch.**

In Main Chat, ask it to do this.

> Create a long-term goal to track releases for the hi-harness/hi-harness repository. Look up the latest release and record it as the baseline for future checks.

The assistant creates a Goal from your description and makes its first check.

You can then add to that Goal.

> Subscribe me to events for new and updated pull requests in hi-harness/hi-harness. When a new PR appears, analyze what it could mean for the next release and keep tracking its status.

For apps you've authorized, you can ask the assistant to find and subscribe to supported events in the conversation.

Open the connection details to check what the subscription covers.

![The Pull Request Updated subscription for hi-harness/hi-harness](/assets/blog/user-guide/subscriptions-en.webp)

In our demo, PR #189 then opened in the repository. hi harness received the event and passed it to the Goal we'd created earlier.

![Details of the incoming GitHub pull request event](/assets/blog/user-guide/github-event-en.webp)

_The actual GitHub event._

The assistant woke Codex, read the PR, analyzed its possible impact and updated the review task in the goal.

![The completed event-triggered run for PR #189, including a failed fetch and its successful retry](/assets/blog/user-guide/event-run-en.webp)

_The run triggered by the event._

**We didn't have to start another conversation.**

### Choose how to handle incoming events

Open **Settings → Model settings → Event processing** to see three options.

![The three event-processing modes](/assets/blog/user-guide/event-model-en.webp)

| Processing mode         | When to use it                                             |
| ----------------------- | ---------------------------------------------------------- |
| Use the main chat model | The default and a good place to start.                     |
| Use a dedicated model   | Configure event decisions independently.                   |
| Collect events only     | Receive and record events for now, without acting on them. |

By default, hi harness uses the main chat model to review incoming events periodically. The interval in the demo was five minutes.

If you receive many events, you can assign a fast, inexpensive model to decide what needs attention, then let a harness such as Codex do the actual work.

## 06. Help the assistant learn how you work

As you start using more Goals, memory and notifications become more important.

### Memory

**You can tell the assistant about long-term preferences in chat.** For example:

> Adjust the topics and difficulty to my existing knowledge, interests and feedback.

In the background, the assistant decides which information is worth keeping and uses those memories in later work where they're relevant.

Select the assistant's avatar in Main Chat and open **My profile → Memory** to inspect its memories and their sources.

![The empty English memory library with filters and the New memory button](/assets/blog/user-guide/memory-en.webp)

A Goal also keeps the context it needs to continue its own work. There's no need to turn every project update into a long-term memory.

### Notifications

We want the assistant to do plenty of work in the background and interrupt us only when it helps. You can specify when you'd like to hear from it in the original request.

> Create a long-term goal for this. Write an article every morning at 9 and notify me when it's ready.

In **Settings → Output rules**, you can also set quiet hours and the interval between proactive reminders.

![Quiet hours and proactive notification settings](/assets/blog/user-guide/notification-settings-en.webp)

The default quiet hours run from 10 p.m. to 8 a.m.

**Even if you haven't received a notification, the assistant may have been working.** Open the Goal at any time to see its latest progress.

## 07. Which tasks are a good fit for hi harness?

### Choosing and refining a goal

After you've used hi harness for a while, look for things that take up your attention repeatedly. You might want to follow a technical field, track a project, organize community feedback or stay up to date on products and information that interest you.

You can add requirements gradually in everyday language. Start with a simple goal and look at what the assistant actually does. If it pays attention to too much irrelevant information, adjust the goal's rules. If it misses a change, add the event source that provides it.

**A good Goal should evolve with what you need.**

### Keep a goal running and limit interruptions

When you assign the goal, tell the assistant when you want a notification.

> Record routine progress in the goal. Contact me when something important changes or when you need me to make a decision.

## 08. Where to look if something goes wrong

Because hi harness can work in the background, you won't necessarily see every run in Main Chat. If the assistant hasn't done what you expected, check these three places.

### Activity log — did the event arrive?

In **Settings → Activity log**, you can see incoming events and their processing status.

![The incoming GitHub event in the activity log](/assets/blog/user-guide/activity-en.webp)

**If the event is missing, check the connector's authorization and the scope of its subscriptions first.**

If it is pending, allow time for the next event review. After receiving the event, the system needs to decide whether it warrants a task.

### Run history — did the task run?

In the conversation for that goal, click the assistant's avatar at the top, open **Run history** and switch to **All**.

Here you can see runs the system triggered on its own and the result of each one.

![The full run history for a goal](/assets/blog/user-guide/execution-history-en.webp)

If a run failed, expand its entry to see the reason.

### Runtime — is the assistant running?

If chat, scheduled tasks and event processing have all stopped working, open **Settings → Runtime** and check the harness connection.

![Illustration of the seven harnesses in 1.2.0 with Codex selected as the current runtime.](/assets/runtime.webp)

Closing the hi harness window allows the background service to keep working. If you quit the application and stop its built-in Runtime, or your computer goes to sleep, local tasks won't run on time.

You can deploy the Runtime Service separately from the client. Keep the device that hosts the Runtime running and awake if you want the assistant to keep working.

---

## One last thing

If this is your first time using a personal agent, pick something you regularly find yourself checking. Create a Goal and let the assistant follow it for you.

**Start with a simple schedule, then connect the apps you use every day.**

As it accumulates goals and memories, the assistant can gradually become part of the way you work.

hi harness is still at an early stage. We'd love to hear about your use cases and any problems you run into on GitHub. Contributions to the project are welcome.

**Website** — [hi-harness.com](https://hi-harness.com/)

**Repository** — [hi-harness/hi-harness](https://github.com/hi-harness/hi-harness)

---

![hi harness supports Codex, Claude Code, OpenCode, OpenClaw, Pi, Antigravity, and DeepSeek Harness.](/docs/assets/readme/hero-en.webp)
