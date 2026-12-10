![Launch banner featuring the hi harness desktop companion](/docs/assets/readme/hi-harness.png)

Today we're releasing hi harness, also known as Xiao Hai (小嗨), and opening its source code under the Apache 2.0 license.

hi harness is an open-source personal agent that works proactively. It gives the harnesses you already use a way to take responsibility for a piece of work across many individual tasks.

**Our goal is simple. Let Xiao Hai follow up so you can give your attention to creating.**

<video controls playsinline preload="none" aria-label="hi harness product demo (Chinese)" poster="/docs/assets/readme/film-cover-en.webp" src="/assets/blog/open-source/launch.mp4"></video>

## Why a personal agent?

When we introduced harnesses to our team, we found that tools like Codex and Claude Code could already handle complex work. **People still had to remember to follow up.**

Say a piece of work stalls because you're missing some information. The information arrives a few days later. You still have to remember the task, find the old conversation and ask the AI to pick up where it left off.

**People have become the messengers who relay work to AI.**

![A switchboard operator says “Let me transfer this chat to” followed by the ChatGPT logo.](/assets/blog/open-source/messenger-en.webp)

**We already have agents that can do the work. All those little things we have to remember still take up room in our heads.**

That's why we built Xiao Hai. We wanted to give existing harnesses the ability to notice when work needs attention and follow it over time.

## What can Xiao Hai do?

**Take the initiative.** Connect apps such as Feishu, DingTalk or Gmail, and Xiao Hai can follow developments that concern you. When something warrants action, it can start working.

**Look after something over time.** Give Xiao Hai a responsibility that needs regular attention. Even after you close the conversation, it can continue when something changes or a scheduled check comes due.

**Learn how you work.** Xiao Hai builds up memories through everyday work. Over time, you can spend less time explaining who you are and giving it the same background.

**Help you concentrate.** Routine work happens in the background. Ordinary updates stay in the app. Xiao Hai reaches out when something needs your attention.

![How the assistant follows a weekly report through tasks, schedules, memory and notifications](/assets/blog/open-source/capabilities-en.webp)

## How does it work?

We built four capabilities around the execution layer to let a harness take the initiative.

### Event-driven decisions

Channel plugins bring external events into Xiao Hai. Alongside native connections to work apps, we integrated Composio to support more sources.

Connecting an app needn't wake the harness for every incoming message. A separate Decision Model considers the current goal and the progress so far, then chooses how to handle the event.

- **Do** wakes the relevant conversation and starts work.
- **Wait** defers action until more information arrives.
- **Record** keeps a record of the event without starting a run.

You can configure the Decision Model independently of the harness that carries out the work.

![The decision model routes incoming events to Do, Wait or Record](/docs/assets/readme/core/routing-en.svg)

### Work that continues around a goal

A conversation can end while the work is still going on.

In Xiao Hai you can organize an ongoing responsibility as a Goal. Each Goal has its own conversation and persistent state to keep track of tasks and progress.

When a new event arrives or a scheduled check runs, the harness can return to the same Goal and continue from the progress it recorded earlier.

The Goal persists between runs, so the model process can stop and start as needed.

![A goal resumes across user input, events and scheduled checks](/docs/assets/readme/core/goal-en.svg)

### Memory and context

We wanted Xiao Hai's memory to extend beyond a compressed chat history.

In the background, it draws long-term memories from conversations and external events while retaining the original sources. You can trace each automatically generated memory back to its source, inspect it in the memory library and correct it.

On a later run, Xiao Hai retrieves the relevant memories and supplies them to the harness. Xiao Hai manages this context, so you can keep using it when you switch harnesses.

![Source records feed memory and the context retrieved during execution](/docs/assets/readme/core/memory-en.svg)

### A separate decision about notifications

A personal agent that takes the initiative could easily interrupt you too often.

We handle background work and proactive notifications separately. When a harness proposes a message to send, a separate review model checks whether it contains something new that deserves your attention.

The system considers your current interaction with the app and your notification settings to decide when to deliver it. A message worth sending might be better delivered later. If it is deferred, Xiao Hai can check again to see whether the situation has changed.

**It can work proactively and still give you space to concentrate.**

![Notification review and user context determine when to send an alert](/docs/assets/readme/core/gate-en.svg)

## Why open source?

We want people to be able to bring the model or harness they already use. Developers should be able to build a personal assistant of their own on top of the same foundation.

From the beginning, we designed hi harness to accommodate different harnesses and let developers extend its core capabilities independently.

We'd particularly welcome contributions in these areas.

- **Channels** to connect more apps and information sources.
- **Decision** to explore how an assistant decides when to take action.
- **Context** to improve long-term memory and context management.
- **Harness** to support more harnesses.
- **Client** to explore new ways of interacting with a personal assistant.

If you have ideas about personal agents, come discuss them on GitHub or send us a pull request. There's a lot left to explore, and we'd like to build it with you.

If you like the project, we'd appreciate a star for **hi harness**.

**Website** — [hi harness](https://hi-harness.com/)

**Repository** — [hi-harness/hi-harness](https://github.com/hi-harness/hi-harness)
