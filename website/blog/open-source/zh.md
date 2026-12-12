![小嗨与工作跟进的开源发布横幅](/assets/blog/open-source/cover.webp)

今天，我们正式发布 hi harness（小嗨），并以 Apache 2.0 协议开放源代码！

hi harness 是一个主动工作的 Personal Agent 开源项目。它让你熟悉的 Harness 从执行单次任务，走向持续负责一件事情。

**我们的目标很简单：让小嗨盯进展，把注意力留给创造！**

<video controls playsinline preload="none" aria-label="hi harness 产品演示（中文）" poster="/docs/assets/readme/film-cover-zh.webp" src="/assets/blog/open-source/launch.mp4"></video>

## 为什么需要Personal Agent？

在团队推广 Harness 的过程中，我们发现，Codex、Claude Code 等工具已经能够胜任相当复杂的工作。

但即使有了这些工具，**跟进事情的责任依然在人身上**。

比如，一项工作因为缺少信息暂时搁置。几天后，相关信息到了，你还得自己想起这件事，再打开对话，让 AI 接着做。

**人类已然成为了AI的传话筒：**

![接线员转接电话的插画，配文“稍等，我给你转”](/assets/blog/open-source/messenger.webp)

**我们已经拥有了能干活的 Agent，但很多琐事仍然在消耗你的前额叶。**

这就是我们做小嗨的初衷：我们希望在现有 Harness 的基础上，让 AI 具备主动工作和长期跟进的能力。

## 小嗨能做什么？

**主动帮你干活。** 接入飞书、钉钉、Gmail 等应用后，小嗨会关注与你有关的工作动态。发现有值得处理的事情，就可以主动开始工作。

**帮你长期管事。** 你可以把一件需要长期跟进的事情交给小嗨。即使结束了当前对话，它也会在有新进展或到了约定时间时继续处理。

**更懂你的工作。** 小嗨会从日常工作中积累记忆。随着使用时间的增长，你不必每次都向 AI 重新介绍自己和工作的背景。

**让你更专注。** 小嗨会在后台处理日常事务。普通进展留在应用内，真正需要你关注的事情才主动提醒。

![小嗨跟进周报时处理任务、定时提醒、记忆和通知的示例](/assets/blog/open-source/capabilities.webp)

## 小嗨是怎么做事的？

为了让 Harness 从被动响应走向主动工作，我们在执行层之外做了四项核心设计。

### 事件驱动的主动决策

小嗨通过 Channel Plugin 接入外部事件。除了原生支持的工作应用，我们也接入了 Composio，进一步扩展应用连接能力。

接入更多信息源，并不意味着每收到一条消息就要调用一次 Harness。我们设计了独立的 Decision Model，结合当前目标和工作进展，判断一条事件是否值得处理。

- **Do：** 唤醒相关会话，开始工作。

- **Wait：** 暂不执行，等待更多信息。

- **Record：** 保留记录，不触发执行。

Decision Model 可以独立于 Harness 配置。这样，判断是否需要工作与真正执行工作，就成了两件不同的事。

![外部事件进入决策模型，分为 Do、Wait 和 Record](/assets/blog/open-source/decision.webp)

### 面向目标的持续执行

一次对话有结束的时候，但一件事情未必如此。

在小嗨中，需要长期跟进的事情可以被组织成一个 Goal。每个 Goal 有自己的会话和持久化状态，用来管理任务及工作进展。

当新的事件到达，或定时检查被触发时，Harness 可以回到同一个 Goal，基于此前的进展继续工作。

持续存在的是 Goal，而不是一个始终运行的模型进程。

![同一个目标在用户输入及事件到达后继续执行](/assets/blog/open-source/goals.webp)

### 完整记忆与上下文

我们希望小嗨的记忆不只是对聊天记录的压缩。

小嗨在后台从对话和外部事件中提炼长期记忆，并保留原始信源。每条自动生成的记忆都有据可查，用户也可以在记忆库中查看和纠正它。

在下一次执行时，相关记忆会被重新检索并提供给 Harness。由于记忆由小嗨统一管理，即使更换 Harness，已经积累的上下文也可以继续使用。

![从原始信源提取记忆，执行时检索相关上下文](/assets/blog/open-source/memory.webp)

### 独立的通知门控

一个主动工作的 Personal Agent，很容易变成一个频繁打扰人的 Personal Agent。

因此，我们把后台执行和主动通知分开设计。

当 Harness 提出一条候选消息时，独立的审核模型会判断它是否包含值得告知用户的新信息。随后，系统结合用户当前的交互状态和通知策略，决定是否立即提醒。

即使一条消息值得提醒，也不一定适合现在发出。对于延后的通知，小嗨还可以重新检查事情是否已经发生变化。

**主动工作，不意味着频繁打扰。**

![通知门控结合用户状态决定何时提醒](/assets/blog/open-source/notifications.webp)

## 为什么开源？

我们不希望 Personal Agent 只能依附于某一个模型或 Harness。用户应该能够继续使用自己熟悉的工具，开发者也应该能够在此基础上构建自己的个人助手。

因此，hi harness 在设计之初就考虑了不同 Harness 的接入，以及核心能力的独立扩展。

我们特别期待社区在以下几个方向上的贡献：

- **Channels：** 接入更多应用和信息来源。

- **Decision：** 探索更好的主动决策机制。

- **Context：** 改进长期记忆与上下文管理。

- **Harness：** 支持更多 Harness。

- **Client：** 探索新的个人助手交互方式。

如果你对 Personal Agent 有自己的想法，欢迎来 GitHub 和我们讨论，也欢迎直接提交 PR。

小嗨还有很多值得探索的地方，希望能和大家一起把它做好。

如果你喜欢这个项目，也欢迎给 **hi harness** 一颗 Star！

**官方网站：**[hi-harness.com](https://hi-harness.com/zh/)

**项目仓库：**[https://github.com/hi-harness/hi-harness](https://github.com/hi-harness/hi-harness)
