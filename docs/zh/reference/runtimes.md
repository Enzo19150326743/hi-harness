# 运行时支持

hi harness v1.3.0 随包提供八种 Harness 驱动。开发版（`main` 分支）还新增 TRAE CLI（`traecli`）。OpenCode 1.x 和 2.x 共用一个驱动。配置好其中任意一种，就能开始主聊。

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
| TRAE CLI               | 已登录且具备组织 CLI 访问权限的 `traecli` CLI。                          | `packages/harness-driver-trae`        |

见 [v1.3.0 发行版驱动清单](https://github.com/hi-harness/hi-harness/blob/v1.3.0/distributions/public/harness.build.json)。自行构建时，请核对所用版本的 `distributions/public/harness.build.json`。

## TRAE CLI

开发版（`main` 分支）通过 ACP（`traecli acp serve`）新增 TRAE CLI 驱动（`packages/harness-driver-trae`）。TRAE CLI 复用 `~/.trae/traecli.toml` 和 `~/.trae/cli/auth.json` 中的登录与配置。请在 Runtime 主机运行 `traecli login` 登录。Runtime 可以安装私有副本 TRAE CLI 0.226.0，不修改系统 `PATH`。

## Antigravity 和 Gemini CLI 凭证

Antigravity 和 Gemini CLI 可以分别使用自己的 CLI 登录或 Gemini API 密钥。

管理员可以在**设置 → Runtime** 中分别为两个 CLI 保存 Gemini API Key。运行服务会先用新密钥查询 Gemini 模型目录，验证失败时保留原密钥。要确认模型能否回复，请使用对应的 Runtime 发送一条消息。

Antigravity 在临时目录中验证密钥，聊天时沿用主机上的权限规则和会话记录。验证和使用密钥都不会更改主机保存的 CLI 登录方式。Gemini CLI 在使用已保存的密钥时采用独立的设置和会话目录。如需自定义模型目录的请求地址，请为 Antigravity 设置 `GOOGLE_GEMINI_BASE_URL`，为 Gemini CLI 设置 `GEMINI_API_BASE_URL`。

保存、更换或清除密钥后，该 CLI 的新连接都会使用更新后的凭证，包括指定了可执行文件路径的配置。清除密钥会恢复原来的 CLI 环境，另一个 CLI 不受影响。没有保存密钥也可以沿用已有的 CLI 登录。设置页无法确认时会显示“CLI 登录状态未验证”。
