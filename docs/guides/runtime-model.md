# Choose a runtime and model

A runtime executes the agent and its tools. A model supplies its responses. Both need to be available before a chat can complete.

## Pick a starting point

Open **Settings → Runtime** and select a harness to check its connection. The [v1.3.0 release](../reference/runtimes.md#bundled-drivers) includes the following eight options.

| Runtime          | First action                                                                                                                           | Check                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Codex            | Use a signed-in installation on the Runtime host, or install Codex and sign in.                                                        | A model is available in Main Chat.                   |
| Claude Code      | Use the existing CLI or ask the host administrator to click **Install**. Run `claude auth login` or set `ANTHROPIC_API_KEY` if needed. | Click **Check again** and look for available models. |
| OpenCode         | Connect a local 2.x CLI over ACP or a 1.x service over HTTP.                                                                           | OpenCode shows **Available**.                        |
| OpenClaw         | Click **Connect** to start a Gateway with the installed OpenClaw CLI.                                                                  | OpenClaw shows **Available**.                        |
| Pi               | Select an available Pi CLI and add a reachable model.                                                                                  | The model appears in the list.                       |
| Antigravity      | Use the existing CLI sign-in, run `agy acp --login`, or save a Gemini API key.                                                         | Check that models appear.                            |
| DeepSeek Harness | For a local installation, use **Configure DeepSeek** to set the provider and credentials.                                              | The details show **Models ready**.                   |
| Gemini CLI       | Use the CLI sign-in on the Runtime host or save a Gemini API key.                                                                      | Select a model and send a test message.              |

Choose the harness in **Main Chat runtime** at the top of the page, or click **Set as main** in its details. If the Runtime Service runs on another computer, [install and sign in](../reference/runtimes.md#bundled-drivers) on that computer.

If a managed Codex CLI download is interrupted, restart the Runtime and open **Settings → Runtime → Codex** to download it again. The Runtime cleans up abandoned downloads on the service host. Another running installer can finish its download.

In chat, type `@` to browse conversations from a reference source. If the Codex CLI is missing or its reader cannot start, select **Open runtime settings** in the Codex group to check the installation. After correcting the problem, reopen the menu to try again.

## Add a custom model

For Codex or Pi, open **Settings → Models**. Next to **Custom models**, click **Manage → Add model**. Choose the provider, enter the API key and, for a custom service, enter the base URL and choose the protocol if prompted. Click **Verify key and get models**, then select a model and save it.

The list accepts OpenAI model IDs (`data[].id`) and Codex slugs (`models[].slug`). If the provider supplies a `display_name`, the picker shows it alongside the ID. For example, **Release assistant** below uses `release-assistant` in requests. The example domain is illustrative.

![Custom models shows Release assistant, its model ID, Chat Completions protocol and a sample provider address.](../assets/model/example.png)

_Check the model ID and protocol on the saved row. A saved row alone does not test connectivity._

Optionally set **Max output tokens** to cap how many tokens each request may generate. Responses API models receive the limit as `max_output_tokens` on every request; leave it empty to use the provider default. Chat Completions providers cannot honor this limit, so the field is disabled for that protocol. The saved limit appears on the model row.

## Change the next run

Click the model name beside Send. Choose an installed runtime on the left rail to browse its models, then select a model or a thinking level to apply it. Star a model to find it under Favorites. Codex and Pi keep their standalone approval/permission shield beside `+` on the left of the composer; enabling Full access requires a second click.

The picker stays open after a selection. Hover over a model and click a level to choose both at once. Search includes collapsed models. Press ⌘1–9 on Mac or Ctrl+1–9 on Windows to select a numbered model without leaving the picker. Click the message field to start typing. Escape clears a search first, then closes the picker and returns focus to the model button.

New goals follow the main chat. For example, choosing Pi in the Friday release goal saves that goal’s runtime, model and access settings together. Changing the main chat later leaves that goal’s check-ins and event follow-ups on Pi. Changing just the model, thinking level or access mode also saves an independent choice. A run already in progress keeps its original settings.

## Switch harnesses in a side chat

Start a side chat in the desktop app and ask Codex to analyze a problem. When the turn ends, click the model name by the message box and choose a Claude Code model. Claude Code takes the next message, and the earlier conversation stays in the chat.

Some conversations opened from another app do not support switching. To share one with a different harness, type `@` in a new chat and select the conversation.

## Verify the selection

Claude Code and Antigravity list the models reported by their CLIs on the Runtime host. Claude Code uses its local permissions unless you select a session permission mode. Antigravity shows the available reasoning levels and keeps each model’s original execution ID.

If the main chat model is unavailable, choose another model beside Send or check the connection in Runtime settings.

Select the model for the conversation. In the main chat, send “Reply with the word ready.” After a reply, continue to [Track your first goal](first-goal.md). If it stalls, check [My assistant does not reply](../troubleshooting/no-reply.md) before changing connector permissions.

If Main Chat says **Message not sent** before a text request leaves the app, check the draft and send it again. If you already started typing another message, your new text stays in the composer and the unsent text remains in the chat. If delivery is uncertain, check the conversation before retrying.

While the assistant is working, type a follow-up and click the send arrow or press Enter. Once the assistant accepts it, the message shows “The assistant accepted your additional instructions.”

In an OpenCode 1.x side chat, select another available model to use it from the next message. The conversation keeps its native session and earlier messages, including after a Runtime Service restart.

To start a side chat with Pi, add a usable model under **Settings → Runtime → Pi**. Pi appears in New chat once a model is available.

A new side chat initially uses the beginning of your first message as its title. As soon as that message is saved, the harness that opened the chat makes one background attempt to name it in the language of your request. The title can appear while the first turn is waiting for approval.

Codex, Pi, and OpenCode 2.x can generate a title in the background. They use the first turn’s model unless you’ve chosen a separate title model. If generation fails, the temporary title stays. You can rename a chat at any time. A generated title never replaces a name you set.

## Fork a side chat

Right-click a side chat and select **Copy current chat** to copy the entire conversation. To start from an earlier point, hover over a reply and select **Fork from here** below it. Messages after that reply stay in the original chat.

The new chat opens automatically with a numbered name such as “Website design (2)”. Use **…** next to the chat to rename it at any time. The **Continued from chat** divider marks the end of the inherited history. Select it to open the original chat.

Each harness adapter declares the two actions separately. Codex currently supports both. Wait for the current reply to finish before copying a chat. The two chats share the workspace. Forking does not revert files, goals, scheduled tasks, or messages sent to other apps.

When you copy a Codex chat, hi harness checks that the entire history matches what you see. If another client has added messages, the copy stops. To keep just the visible conversation, select **Fork from here** on the last matching reply. A reply fork checks the history only through the selected reply.

If the new chat does not open, you can repeat the original action to retrieve the same branch. **Create another chat** starts a separate request and may create a second copy.

## Antigravity permissions

The installed CLI enforces the rules in `~/.gemini/antigravity-cli/settings.json`. If you rely on these rules, use a recent CLI. Version 1.5.26 can ignore deny rules in ACP sessions.

- **Request approval** is the default. You decide which requests to approve.
- **Accept edits**, when available, lets Antigravity edit workspace files automatically. Commands and other actions keep their approval rules.
- **Full access** requires confirmation. hi harness approves native requests that offer a one-time approval, even when the CLI lacks Auto mode.

The host still controls file and network access. hi harness tools keep their own authorization checks, and background tasks that explicitly require approval still ask.

## Check subscription limits

Open the desktop pet panel on macOS or Windows. Hover over **Usage** beside the close button for a preview, or click to keep it open. Choose **All runtimes** or filter by runtime. Click the icon again, click outside the popover, or press Esc to return to your messages without losing your place.

Each time you open Usage, the panel requests the remaining percentages and reset times from connected runtimes. Codex reports subscription windows and any separate model limits. **Unavailable** means the runtime has no connection or supplies no balance. A reported **0%** means the window is exhausted.

## Check background usage

Open **Model usage → Background quota** in Settings to see the current cycle's usage, quota, and next reset. Use the refresh button to check immediately, or expand the usage breakdown for the remaining tokens and source totals. Save changes to the daily quota or reset time with **Save budget**. Changes to **Background savings prompts** take effect immediately. The quota applies to automatic background work across assistants on the same local account.

## Harness setup by provider

For Gemini CLI, open **Settings → Runtime → Gemini CLI**. Use the existing CLI sign-in or [configure a Gemini API key](../reference/runtimes.md#antigravity-and-gemini-cli-credentials). Development builds from `main` also support Qwen Code (`qwen`) and [Kimi Code CLI](../reference/runtimes.md#kimi-code-cli) (`kimi`).

In **Settings → Runtime**, open a harness under **Added** to see its connection and settings. To set up another one, look under **Other runtimes**.

### WorkBuddy

During initial setup, search for **WorkBuddy** or **CodeBuddy**. Choose **Install** if the CLI is missing, or **Configure** to sign in with an existing installation. You can cancel an active download when the cancel button appears.

1. Open **Settings → Runtime → WorkBuddy** on a local, single-account Runtime. If no compatible CLI is found, choose **Install**. Each installation fetches `@tencent-ai/codebuddy-code@latest` from npm. The Runtime checks the CLI in its final directory before switching versions. A failed update leaves the previous installation available.
2. If the CLI needs authorization, choose **Sign in to WorkBuddy** and then **Open sign-in page**. You can scan the QR code with WeChat. The npm CLI opens the Chinese CodeBuddy site. The bundled CLI opens the WorkBuddy site. Each client may require a separate sign-in.
3. Select WorkBuddy for your main chat. Check the default model before sending, or select another available model and reasoning level. Side chats keep their own selections.

The model list can take a few seconds to load while WorkBuddy checks your account. Older chats saved with `auto` use the account default. If a model you chose becomes unavailable, select an available model and reasoning level, then send again. Hi harness won’t automatically switch to a paid variant.

After the Runtime restarts, Main and Goal chats start new WorkBuddy sessions with context from the messages saved in hi harness. Only side chats resume the original WorkBuddy session.

To continue a side chat, use the same OS user, CLI, account and workspace. If an upgrade cannot find the original session, the Runtime checks the original CLI when it is still available. If recovery fails, restore the original account, workspace and CLI, or start a new side chat. Your messages stay in hi harness. When a connection drops during a tool call, inspect the result before retrying to avoid repeating the action. For exhausted credits, select an available model or check your WorkBuddy plan.

### OpenCode 2.x

Open **Settings → Runtime → OpenCode** to check the version. If the Runtime host has several installations, hi harness tries the first working `opencode` on its `PATH` before `opencode2` or a managed installation. OpenCode 1.x uses HTTP and 2.x uses ACP.

If no working CLI is available, select **Install** to install the latest stable 2.x release. This leaves existing installations in place. Once connected, click **Set as main** to use OpenCode for Main Chat.

On a private, single-owner desktop Runtime, OpenCode uses the sign-in and settings of the operating system user running the service. Shared or public services keep separate OpenCode data for each account and agent. An explicitly configured OpenCode home still applies. For OpenCode 2.x, an administrator can copy the command from **OpenCode sign-in**, run it on the Runtime host if needed, then select **Refresh sign-in status**.

The model picker shows the reasoning levels reported for each model. In Main and sidechats, **More sessions** can quote OpenCode history. Use the history sidechat picker to continue a native session.

When you switch models within an active OpenCode 2.x session, hi harness saves your selection after OpenCode confirms the switch. If OpenCode rejects the switch, the previous selection stays in place. If a turn is still running, wait for it to finish and try again.

OpenCode 2.x loads recent history first and fetches older messages as you page back. When you quote a chat, hi harness uses the messages you saw in hi harness. If you started the session in the OpenCode terminal and continued it here, the quote combines the terminal history with the messages saved here. History references preserve user-authored text, including literal XML tags.

Model usage includes cache reads and writes in input tokens and reasoning in output tokens. The cache hit rate is available when OpenCode reports cache reads.

### Antigravity

In **Settings → Runtime → Antigravity**, you can use the existing CLI sign-in or enter a Gemini API key and choose **Verify and save**. The Runtime checks access to the model catalog without sending a chat message. If verification fails, the previous key stays in use.

If the Runtime cannot read a saved Antigravity or Gemini CLI key, it keeps the file and falls back to the CLI’s usual sign-in method. An administrator can choose **Reset saved key** in that CLI’s settings to remove the unreadable copy, then enter a new key.

With an API key, hi harness adds chat models from the Gemini API only when the installed CLI accepts their IDs in a temporary session. If a page fails to load, the picker keeps the CLI models and any models it has already loaded. It retries the catalog on the next refresh.

Saving or clearing an API key keeps your Antigravity side chats and host settings.

### Claude Code

During initial setup, hi harness checks whether the Claude Code profile can start on the Runtime host, including profiles with a custom command. If no working CLI is available, a host administrator can select **Install** during setup or in **Settings → Runtime**. The Runtime installs and checks a private copy without changing the system `PATH`.

Claude Code uses the host’s existing sign-in and settings. If you need to sign in, run the command shown in Claude Code’s setup drawer or details on the Runtime host, then select **Check again**. Choose **Set as main** when the profile is ready.

### TRAE CLI

During initial setup, hi harness checks whether the TRAE CLI profile can start on the Runtime host. If no working CLI is available, a host administrator can select **Install** during setup or in **Settings → Runtime**. The Runtime installs and checks a private copy of TRAE CLI 0.226.0 without changing the system `PATH`.

TRAE CLI uses the host’s existing sign-in and configuration in `~/.trae/traecli.toml` and `~/.trae/cli/auth.json`. If you are signed out, run the command shown in TRAE CLI’s details on the Runtime host, then select **Check again**. If the account is signed in but has no CLI models, confirm that the organization or plan includes TRAE CLI access. The model picker keeps the CLI’s native models and reasoning levels. **Request approval** is the default; **Full access** requires confirmation.

### Kimi Code CLI

Kimi Code CLI uses `kimi acp`. Development builds from `main` detect and reuse an existing `kimi` binary on the Runtime host’s `PATH` (or `~/.kimi-code/bin`) or an explicit `command` configured for the profile. If no working CLI is available, a host administrator can select **Install** during onboarding or in **Settings → Runtime** to download the official standalone Kimi Code CLI binary (verified by SHA-256) into the Runtime’s private tools directory without modifying the system `PATH`.

On a local, single-owner Runtime host, choose your account region (**Mainland China (`kimi.com`)** or **Global (`kimi.ai`)**) and select **Sign in to Kimi** in onboarding or **Settings → Runtime → Kimi Code CLI** to launch `kimi login` in your browser, show the fallback verification link and device code, cancel automatically if you close the panel, and refresh available models once authorization completes. On remote or headless hosts, copy and run `kimi login` (or `kimi login --region global` for `kimi.ai` accounts) in a terminal on the service host, then select **Check again**. Model discovery alone does not confirm that the account can run inference: an account may list models and still return `AUTH_REQUIRED` (`-32000` / `model_authorization_failed`) on the first prompt if sign-in, subscription, or account access is missing.

The picker shows the models and model-specific thinking levels advertised by the CLI (for example `low`/`high`/`max` or `on`/`off`). Switching models never carries over an unsupported thinking level from the previous model. Sessions default to **Request approval** (`ask`) with one-time decisions; hi harness does not switch Kimi into `yolo` mode by default. Image and text file attachments are forwarded according to the capabilities advertised by the CLI.

After a Runtime restart, Main Chat and Goal conversations start a new Kimi session on the next turn. hi harness rebuilds context from saved history. Side Chats can resume the previous native session. See the [Kimi Code CLI reference](../reference/runtimes.md#kimi-code-cli).
