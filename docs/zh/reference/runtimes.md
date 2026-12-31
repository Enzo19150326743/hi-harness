# 运行时支持

hi harness v1.3.0 随包提供八种 Harness 驱动。OpenCode 1.x 和 2.x 共用一个驱动。开发版（`main` 分支）还新增 Qwen Code（`qwen`）、TRAE CLI（`traecli`）、Kimi Code CLI（`kimi`）和 WorkBuddy。配置好其中任意一种，就能开始主聊。

![小嗨和可用于主聊的 Harness。](../../assets/readme/hero-zh.webp)

## 桌面端选择

打开 **设置 → Runtime**，从 **主聊 Runtime** 中选择可用的 Harness。也可以打开对应条目的详情，点 **设为主聊**。安装、登录和选择模型的步骤见[运行时和模型设置指南](../guides/runtime-model.md)。

## 可用操作

不同 Harness 支持的操作有所不同。开发集成时，请先查询当前运行时返回的能力，确认会话支持你需要的操作。

## 随包提供的驱动

| 驱动                   | 使用方需要提供                                                           | 参考模块                              |
| ---------------------- | ------------------------------------------------------------------------ | ------------------------------------- |
| Codex                  | Runtime 主机上已登录的 Codex CLI。可以沿用已有安装，也可以在小嗨中安装。 | `packages/harness-driver-codex`       |
| Claude Code            | 有效的登录或 API 凭据。主机管理员可在小嗨中安装 CLI。                    | `packages/harness-driver-claude-code` |
| OpenCode               | 通过 ACP 连接本机 OpenCode 2.x，或通过 HTTP 连接 OpenCode 1.x。          | `packages/harness-driver-opencode`    |
| OpenClaw               | 可访问的 OpenClaw Gateway，以及所需的助手和配置绑定。                    | `packages/harness-driver-openclaw`    |
| Pi                     | 服务主机上的兼容 Pi CLI，以及可访问的模型。                              | `packages/harness-driver-pi`          |
| Google Antigravity CLI | `agy` 和已有的 CLI 登录或 Gemini API 密钥。                              | `packages/harness-driver-antigravity` |
| DeepSeek Harness       | 已安装的 `dsh` CLI，以及已配置的模型提供方和凭据。                       | `packages/harness-driver-dsh`         |
| Gemini CLI             | `gemini` 和已有的 CLI 登录或 Gemini API 密钥。                           | `packages/harness-driver-gemini`      |
| Qwen Code              | 已配置服务商或已登录的 `qwen` CLI。                                      | `packages/harness-driver-qwen-code`   |
| TRAE CLI               | 已登录且具备组织 CLI 访问权限的 `traecli` CLI。                          | `packages/harness-driver-trae`        |
| WorkBuddy              | 本机单账号 Runtime 上已登录 WorkBuddy 的兼容 CLI。                       | `packages/harness-driver-workbuddy`   |
| Kimi Code CLI          | 本机已有或由 Runtime 托管安装的 `kimi` CLI 及账号登录。                  | `packages/harness-driver-kimi`        |

见 [v1.3.0 发行版驱动清单](https://github.com/hi-harness/hi-harness/blob/v1.3.0/distributions/public/harness.build.json)。自行构建时，请核对所用版本的 `distributions/public/harness.build.json`。

## TRAE CLI

开发版（`main` 分支）通过 ACP（`traecli acp serve`）新增 TRAE CLI 驱动（`packages/harness-driver-trae`）。TRAE CLI 复用 `~/.trae/traecli.toml` 和 `~/.trae/cli/auth.json` 中的登录与配置。请在 Runtime 主机运行 `traecli login` 登录。Runtime 可以安装私有副本 TRAE CLI 0.226.0，不修改系统 `PATH`。

## WorkBuddy

WorkBuddy 驱动（`packages/harness-driver-workbuddy`）使用支持 HTTP ACP 的 CLI。Runtime 依次检查托管安装、WorkBuddy 桌面应用自带的 CLI 和宿主 PATH 中的命令。检测时会验证协议和中国站登录方式，不会发起登录。CLI 不支持所请求的 `auto` 或 `fullAccess` 时，驱动要求确认 `default` 模式，由宿主处理审批请求。驱动在发送前复核实际权限模式。若 CLI 无法确认模式切换，本轮将停止。请使用本机单账号、具有管理权限的私有 Runtime。登录态和原生会话由 CLI 保存。详见[设置 WorkBuddy](../guides/runtime-model.md#workbuddy)。

## Antigravity 和 Gemini CLI 凭证

Antigravity 和 Gemini CLI 可以分别使用自己的 CLI 登录或 Gemini API 密钥。

管理员可以在**设置 → Runtime** 中分别为两个 CLI 保存 Gemini API Key。运行服务会先用新密钥查询 Gemini 模型目录，验证失败时保留原密钥。要确认模型能否回复，请使用对应的 Runtime 发送一条消息。

Antigravity 在临时目录中验证密钥，聊天时沿用主机上的权限规则和会话记录。验证和使用密钥都不会更改主机保存的 CLI 登录方式。Gemini CLI 在使用已保存的密钥时采用独立的设置和会话目录。如需自定义模型目录的请求地址，请为 Antigravity 设置 `GOOGLE_GEMINI_BASE_URL`，为 Gemini CLI 设置 `GEMINI_API_BASE_URL`。

保存、更换或清除密钥后，该 CLI 的新连接都会使用更新后的凭证，包括指定了可执行文件路径的配置。清除密钥会恢复原来的 CLI 环境，另一个 CLI 不受影响。没有保存密钥也可以沿用已有的 CLI 登录。设置页无法确认时会显示“CLI 登录状态未验证”。

### 检查 Antigravity 登录

“CLI 可用”表示运行服务可以找到 CLI。点击“检查登录”会在服务主机执行 `agy login --status`。如果检查失败，请检查网络和 CLI 版本后重试。API Key 验证和 CLI 登录相互独立，两者都不会测试模型响应。

当 CLI 确认未登录或凭据已过期时，本机和远端 Runtime 都可点击“登录 Antigravity”。请在 5 分钟内完成以下两步，不要分享登录链接或授权码。

1. 点击“打开浏览器登录”，或点击“复制登录链接”后在指定浏览器中打开。
2. 粘贴授权码或回调页面的完整链接，点击“提交完成登录”。服务会自动复检。点击“取消”可终止等待中的 CLI 进程。

也可以复制页面上的 `agy acp --login` 命令，以运行服务的用户身份在服务主机执行，再点击“检查登录”。清除已保存的密钥或完成 Google 登录后，如果没有其他已配置的密钥，服务会清理 CLI 残留的 Gemini API Key 登录方式。

## 在远端 Gateway 登录 Codex

在 Mac 的「设置 → 环境管理」中添加远端地址和访问密钥。测试连接不会切换环境。保存多个环境后，可从会话列表顶部切换整个应用，无需重启。会话、文件和模型配置不会自动同步；切回后可继续使用原数据。连接失败时会保留原环境和草稿。

以管理员身份连接 Gateway，在新主聊或「设置 → 环境管理」中使用浏览器授权登录。自定义模型单独配置。

- **浏览器授权**。打开或复制 OpenAI 登录链接，把完整回调地址或授权码粘回客户端。即使浏览器提示无法访问 localhost，也可以复制地址栏内容。远端 Runtime 只会连接同机 CLI 的 `127.0.0.1:1455`，无需对外开放该端口。

**独立模型配置（非账号登录）**。填写可信的 Responses 服务地址、密钥和模型 ID。测试连接会发送一条简短请求，可能产生费用。保存后在主聊确认所选模型。

CLI 登录状态保存在远端开发机。不同信任范围应使用独立的 Runtime。在隔离网络之外请使用 HTTPS。

## Kimi Code CLI

**开发版**（`main` 分支）新增基于 ACP v1 stdio JSON-RPC（`kimi acp`）的 Kimi Code CLI 驱动（`packages/harness-driver-kimi`）。该功能不包含在 v1.3.0 中。

- **托管安装与 `PATH` 复用**：Runtime Service 默认优先检测并复用服务主机 `PATH` 上已有的 `kimi`，其次检查托管工具目录和常见用户目录（含 `~/.kimi-code/bin`）。若未检测到可用安装，管理员可在首次引导或**设置 → Runtime** 中点击**安装**，从 `code.kimi.com` 下载官方独立 `kimi` 二进制并执行 SHA-256 校验（支持进度显示与取消，不修改主机 `PATH`）。尚未安装 CLI 时，模型列表请求返回 HTTP 503（`harness_cli_missing`）；显式指定 `command` 会跳过自动发现（不存在时返回 `unavailable`）。发现阶段仅通过 ACP `initialize` 握手校验身份和协议版本（`agentInfo.name === "Kimi Code CLI"`、协议版本 `1`），不会发送 Prompt。
- **应用内浏览器登录与终端兜底**：在单用户本机 Runtime 上，点击**登录 Kimi** 会启动 `kimi login --region mainland-cn|global` 打开浏览器完成授权，并在界面展示从 `stderr` 解析的授权链接与设备码作为兜底（不重复打开浏览器）；取消或关闭登录面板时会自动结束后台进程，授权完成后立即刷新缓存的 Kimi 状态与模型列表，无需重启 Runtime Service。连接远端或无桌面环境主机时，可复制 `kimi login` 命令在服务主机终端执行后点击**重新检测**（本地凭据和配置文件变更会自动使缓存连接失效）。模型发现成功不代表推理一定已授权；`session/prompt` 阶段返回 `AUTH_REQUIRED`（`-32000`）会映射为 `model_authorization_failed`。请勿向 hi harness 提供凭据文件或粘贴 API Key。
- **模型与思考强度**：动态发现模型以及按模型区分的 `thought_level` 选项（如 `low`/`high`/`max` 或 `on`/`off`）。切换时先应用模型再应用思考强度，并核对返回的 `configOptions`。
- **附件、审批与取消**：图片块受 `agentCapabilities.promptCapabilities.image` 能力门控；文本附件使用 `resource_link`。工具审批默认采用 `ask` 单次决定（`allow_once` / `reject_once`）。取消会终止当前回合且保持会话后续可用。当前未启用 `session/fork`。
- **会话恢复**：Runtime 重启后，主聊和 Goal 对话会开启新的原生会话，并从 hi harness 保存的历史记录重建上下文。旁聊可通过共享 ACP 适配器复用原来的 `nativeSessionId`。断线后，系统不会自动重发执行结果不确定的请求。
