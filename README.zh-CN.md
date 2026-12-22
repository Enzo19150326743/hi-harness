<p align="right"><a href="README.md">English</a> · <strong>简体中文</strong></p>

<p align="center"><img src="docs/assets/readme/brand.svg" width="326" alt="hi harness"></p>

<p align="center"><strong>让你熟悉的 Harness 成为主动工作的个人助手。</strong></p>

<p align="center">开源 · 自选 Harness · 主动式 AI</p>

<p align="center">
  <a href="#快速开始"><img src="docs/assets/readme/links/start-zh.png" alt="快速开始" width="69" height="28"></a>&nbsp;
  <a href="https://hi-harness.com/docs/zh/"><img src="docs/assets/readme/links/docs-zh.png" alt="中文文档" width="46" height="28"></a>&nbsp;
  <a href="https://hi-harness.com/zh/"><img src="docs/assets/readme/links/site-zh.png" alt="官网" width="46" height="28"></a>
</p>

<p align="center">
  <a href="https://hi-harness.com/zh/#wechat"><img src="docs/assets/readme/links/wechat-zh.svg" alt="微信交流群" width="118" height="28"></a>&nbsp;
  <a href="https://x.com/hi_harness_x"><img src="docs/assets/readme/links/x.png" alt="在 X 上关注 hi harness" width="52" height="28"></a>&nbsp;
  <a href="https://www.youtube.com/channel/UCrzC-pmmJ6nQc5JlHmxUvPw"><img src="docs/assets/readme/links/youtube.png" alt="hi harness 的 YouTube 频道" width="106" height="28"></a>&nbsp;
  <a href="https://www.reddit.com/user/hi_harness/"><img src="docs/assets/readme/links/reddit.png" alt="hi harness 的 Reddit 主页" width="94" height="28"></a>&nbsp;
  <a href="mailto:hi.harness.official@gmail.com"><img src="docs/assets/readme/links/email.png" alt="给 hi harness 发邮件" width="85" height="28"></a>
</p>

<p align="center"><img src="docs/assets/readme/hero-zh.webp" width="900" alt="hi harness 支持 Codex、Claude Code、OpenCode、OpenClaw、Pi、Antigravity 和 DeepSeek Harness。"></p>

<p align="center"><a href="https://hi-harness.com/zh/demo/">体验互动演示 →</a></p>

## 为什么做 hi harness？

你熟悉的 Harness 已经能处理很多任务。可对话一结束，往往还得你自己留意变化、回忆进度，再提醒它接着做。

我们希望改变这种交互方式。AI 应该能够主动感知信息、持续推进目标、积累对用户的理解，并在真正需要人参与时发起协作。

hi harness 为现有 Harness 提供了这些能力。你无需更换熟悉的工具，就能拥有一个主动工作的个人助手。

## 认识小嗨

小嗨（hi bot）是 hi harness 的桌面伙伴。无需时刻打开对话窗口，你也能了解工作进展、接收重要提醒，并随时参与决策。

在 macOS 上，桌宠挡住主聊消息时会收起到窗口顶部。点击顶部图标即可展开，切换窗口后仍会保持展开。等桌宠和消息错开后，下次遮挡时才会再次收起。

https://github.com/user-attachments/assets/8b33a90d-f2cd-44fe-af43-394365571d1f

[体验官网互动演示 →](https://hi-harness.com/zh/demo/)

## 核心能力

### 主动处理

hi harness 通过渠道插件接入飞书、钉钉和桌面系统通知，通过 Composio 连接 Gmail 等应用。

外部事件不会直接触发 Harness 执行。独立的 Decision Model 结合用户上下文、目标和当前进展，判断事件的相关性与处理时机：立即处理、等待更多信息，或仅作记录。决策层支持多种模型服务，也可以与负责执行的 Harness 分开配置。

<p align="center"><img src="docs/assets/readme/core/routing-zh.svg" width="840" alt="来自应用、系统通知和 Composio 的事件经过 Decision Model 分流。"></p>

### 持续跟进

hi harness 引入 Goal，将长期目标从单次对话中独立出来。每个 Goal 拥有自己的会话、任务、约束和进展记录，多个目标可以独立推进。

用户输入、外部事件和定时检查都可以驱动 Goal 继续工作。每次执行时，Harness 都能获得当前目标、未完成事项和已有进展，在此前工作的基础上继续推进，而不必重新理解整件事情。

<p align="center"><img src="docs/assets/readme/core/goal-zh.svg" width="840" alt="同一个 Goal 为不同时间发生的 Harness 执行保存任务与进展。"></p>

### 完整记忆

hi harness 将原始对话、目标状态和长期记忆分开管理。在后台从对话与外部事件中提炼有长期价值的信息，保留来源与原文引用，并对已有记忆进行合并、更新和冲突判断。

每次执行前，系统按需检索和筛选相关记忆，为 Harness 补充上下文。记忆由 hi harness 统一管理，不绑定单一 Harness，用户也可以随时查看、编辑或删除。

<p align="center"><img src="docs/assets/readme/core/memory-zh.svg" width="840" alt="对话和事件经过引用核验成为记忆，再按相关性进入本轮上下文。"></p>

### 通知门控

主动工作与主动通知是两件不同的事。hi harness 将工作执行与消息交付解耦，使用独立的审核模型判断候选消息是否具有足够的信息价值，并核查是否重复、过期或已经处理。

在此基础上，系统结合用户当前的交互状态、免打扰时间和通知预算，决定立即提醒、延后提醒、仅在应用内展示或静默处理。让助手不仅知道该做什么，也知道什么时候该开口。

<p align="center"><img src="docs/assets/readme/core/gate-zh.svg" width="840" alt="候选消息经过内容审核与投递策略，得到四种交付结果。"></p>

## 开放与扩展

- **自选 Harness**：1.2.0 支持 Codex、Claude Code、OpenCode、OpenClaw、Pi、Antigravity 和 DeepSeek Harness。[这七种 Harness](docs/zh/reference/runtimes.md) 都可以用于主聊。
- **应用连接**：关注已授权的飞书文档。启用事件决策后，相关变化可以触发目标跟进。
- **灵活部署**：桌面客户端与 Runtime Service 可一体运行，也可独立部署。
- **开放架构**：通过 Channel Plugin 扩展应用连接与工具，通过 Harness Adapter 接入更多 Harness。

## 快速开始

### 安装

| 平台                | 系统要求                             | 安装方式及发布状态                                                                                                                                                                              |
| ------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **macOS**           | Apple 芯片，macOS 14 及以上          | [已签名并公证的 DMG](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-macos-arm64.dmg)                                                                              |
| **Windows**         | 仅限 Windows 11 x64 测试设备         | [测试版 EXE](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-windows-x64-TEST.exe) 使用自签名证书，安装前请阅读[证书信任范围](docs/zh/guides/install.md#windows)。 |
| **Android**         | Android 7.0 及以上，ARM64 或 ARMv7   | [下载 APK](https://github.com/hi-harness/hi-harness/releases/latest/download/hi-harness-android.apk)                                                                                            |
| **iOS**             | TestFlight                           | 正在筹备，暂未开放外部测试。                                                                                                                                                                    |
| **Web**             | 支持 WebCrypto 和 IndexedDB 的浏览器 | [打开 Web 客户端](https://web.hi-harness.com/)                                                                                                                                                  |
| **Runtime Service** | macOS 或 Windows                     | 随桌面安装包提供，也可[从源码独立构建](docs/zh/developers/source-dev.md#构建并启动运行服务)。                                                                                                   |

校验和安装步骤见[下载和安装](docs/zh/guides/install.md)。要在手机或浏览器上继续电脑里的对话，请按照[多端连接指南](docs/zh/guides/multi-device.md)配对，并保持 Runtime 所在主机在线。手机或浏览器能访问电脑的局域网地址或公网 HTTPS 地址时，可用 Direct 直连。无法直达时，可[申请官方 Hub](https://apply.hi-harness.com/zh/) 或[自行部署 Hub](apps/hub/README.zh-CN.md)。

<p align="center"><strong>加入 hi harness 微信交流群</strong><br>和开发团队交流使用体验、反馈问题、讨论新功能。</p>

<p align="center"><a href="https://hi-harness.com/zh/#wechat"><img src="docs/assets/readme/links/wechat-group.png" alt="hi harness 微信交流群二维码" width="180"></a></p>

### 从源码运行

两个平台都需要 Node.js 22.19+ 和 pnpm 10.32.1。先在仓库根目录安装依赖。

```sh
pnpm install --frozen-lockfile
```

| 平台                                                                                         | 额外工具                 | 命令与用途                                                           |
| -------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------------------------- |
| <img src="docs/assets/readme/links/apple.svg" width="16" height="16" alt=""> **macOS**       | Xcode Command Line Tools | `pnpm dev`<br>启动桌面端和本地 Runtime Service。                     |
| <img src="docs/assets/readme/links/windows11.svg" width="16" height="16" alt=""> **Windows** | .NET 10 SDK              | `pnpm build:desktop`<br>构建桌面端，启动后连接已有 Runtime Service。 |

在 macOS 上只开发服务端时，运行 `pnpm runtime:dev`。

### 连接 Harness

打开 **设置 → Runtime**，选择你常用的 Harness，点击 **设为 Runtime**。如需安装或登录，请参阅 [Harness 与模型配置指南](docs/zh/guides/runtime-model.md)。

### 创建第一个目标

告诉小嗨你希望持续跟进什么。相关对话、待办和进展将统一保存在目标中。

你也可以设置定时跟进，让小嗨在指定时间主动推进工作。定时任务需要 Runtime Service 保持在线。

[目标使用指南](docs/zh/guides/first-goal.md)

### 独立部署

Runtime Service 支持独立构建与部署，桌面客户端可连接远程服务。

```bash
pnpm install --frozen-lockfile
pnpm build:runtime ./runtime-bundle
```

在与目标主机操作系统、架构一致的环境中构建，将完整服务包复制至目标主机并保留符号链接。

完成服务、账号及 Harness 配置后，在部署目录启动服务。

macOS：

```bash
./hh-runtime
```

Windows：

```powershell
.\hh-runtime.cmd
```

[部署指南](docs/zh/developers/source-dev.md#构建并启动运行服务) · [服务配置](docs/zh/reference/config.md)

## 文档

| 文档                                             | 简介                                      |
| ------------------------------------------------ | ----------------------------------------- |
| [使用指南](https://hi-harness.com/docs/zh/)      | 目标管理、定时任务、记忆与通知            |
| [应用连接](docs/zh/guides/sources.md)            | 应用授权、消息渠道与事件订阅              |
| [Harness Adapter](docs/zh/developers/adapter.md) | Harness 接入、会话管理与执行契约          |
| [插件开发](docs/zh/developers/plugin.md)         | 工具、消息渠道与插件开发                  |
| [架构导读](docs/zh/developers/request.md)        | 核心领域模型与请求链路                    |
| [SDK 与协议](docs/zh/reference/sdk.md)           | 客户端接口与集成协议                      |
| [构建与部署](docs/zh/developers/source-dev.md)   | 桌面客户端与 Runtime Service 的构建及部署 |

## 开发计划与社区贡献

- [版本计划](https://github.com/hi-harness/hi-harness/milestones)　查看正在开发的版本及计划内容。
- [贡献指南](CONTRIBUTING.md)　了解如何参与 hi harness 的开发。

我们希望 hi harness 成为一个开放的个人助手基础设施，与社区一起探索 AI 主动工作的更多可能性。

无论是新的 Harness 接入、应用连接、插件开发，还是功能改进、Bug 修复和文档完善，我们都欢迎你的参与。

- [报告 Bug](https://github.com/hi-harness/hi-harness/issues/new?template=bug_report.yml)，请附上运行环境与复现步骤。
- [建议新功能或提出体验改进](https://github.com/hi-harness/hi-harness/issues/new?template=feature_request.yml)。
- 使用问题可以到[问答区](https://github.com/hi-harness/hi-harness/discussions/categories/q-a)提问，早期想法可以到[想法讨论区](https://github.com/hi-harness/hi-harness/discussions/categories/ideas)交流。
- 社区参与约定见[行为准则](CODE_OF_CONDUCT.md)，安全问题请按[安全说明](SECURITY.md)私下报告。

欢迎通过以下渠道与我们交流。

<p>
  <a href="https://x.com/hi_harness_x"><img src="docs/assets/readme/links/x.png" alt="在 X 上关注 hi harness" width="52" height="28"></a>&nbsp;
  <a href="https://www.youtube.com/channel/UCrzC-pmmJ6nQc5JlHmxUvPw"><img src="docs/assets/readme/links/youtube.png" alt="hi harness 的 YouTube 频道" width="106" height="28"></a>&nbsp;
  <a href="https://www.reddit.com/user/hi_harness/"><img src="docs/assets/readme/links/reddit.png" alt="hi harness 的 Reddit 主页" width="94" height="28"></a>&nbsp;
  <a href="mailto:hi.harness.official@gmail.com"><img src="docs/assets/readme/links/email.png" alt="给 hi harness 发邮件" width="85" height="28"></a>
</p>

## 致谢

感谢 [Codex](https://github.com/openai/codex)、Claude Code、[OpenCode](https://github.com/anomalyco/opencode)、[OpenClaw](https://github.com/openclaw/openclaw)、[Pi](https://github.com/earendil-works/pi)、Antigravity 和 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的开发团队。

感谢 [Composio](https://composio.dev) 提供事件接入能力。

## 贡献者

代码、文档与集成的贡献记录可以在 [GitHub 贡献者页面](https://github.com/hi-harness/hi-harness/graphs/contributors) 查看。

<a href="https://github.com/hi-harness/hi-harness/graphs/contributors"><img src="https://contrib.rocks/image?repo=hi-harness%2Fhi-harness" alt="在 GitHub 查看贡献者"></a>

## Star History

[在 GitHub 查看关注项目的人](https://github.com/hi-harness/hi-harness/stargazers)。趋势图记录项目的 Star 变化。

<a href="https://www.star-history.com/hi-harness/hi-harness">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=hi-harness/hi-harness&amp;type=date&amp;legend=top-left&amp;theme=dark">
    <img src="https://api.star-history.com/chart?repos=hi-harness/hi-harness&amp;type=date&amp;legend=top-left" alt="hi harness Star History">
  </picture>
</a>

## 许可证

本项目采用 [Apache License 2.0](https://github.com/hi-harness/hi-harness/blob/main/LICENSE) 开源协议。
