# Runtime support

hi harness v1.3.0 includes eight harness drivers. OpenCode 1.x and 2.x share one driver. Development builds from `main` also add Qwen Code (`qwen`), TRAE CLI (`traecli`), Kimi Code CLI (`kimi`), and WorkBuddy. Choose any configured harness for Main Chat once you’ve set it up.

![hi bot and the harnesses you can use for Main Chat.](../assets/readme/hero-en.webp)

## Desktop choices

Open **Settings → Runtime** and choose a harness from **Main Chat runtime**. You can also open its details and click **Set as main**. For installation, sign-in, and model selection, see [Choose a runtime and model](../guides/runtime-model.md#pick-a-starting-point).

## Available actions

Driver selection makes a runtime available for configuration. Its live capabilities determine whether a particular session supports an action. Inspect them before relying on that action in an integration.

## Bundled drivers

| Driver                 | What you provide                                                                                               | Reference module                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Codex                  | A signed-in Codex CLI on the Runtime host. You can use an existing installation or install it from hi harness. | `packages/harness-driver-codex`       |
| Claude Code            | An active sign-in or API credentials. The host administrator can install the CLI from hi harness.              | `packages/harness-driver-claude-code` |
| OpenCode               | Local OpenCode 2.x over ACP, or OpenCode 1.x over HTTP.                                                        | `packages/harness-driver-opencode`    |
| OpenClaw               | A reachable Gateway and the agent/profile binding required by the integration.                                 | `packages/harness-driver-openclaw`    |
| Pi                     | A compatible Pi CLI on the service host and a reachable model.                                                 | `packages/harness-driver-pi`          |
| Google Antigravity CLI | `agy` with an existing CLI sign-in or a Gemini API key.                                                        | `packages/harness-driver-antigravity` |
| DeepSeek Harness       | The `dsh` CLI with a model provider and credentials configured.                                                | `packages/harness-driver-dsh`         |
| Gemini CLI             | `gemini` with an existing CLI sign-in or a Gemini API key.                                                     | `packages/harness-driver-gemini`      |
| Qwen Code              | The `qwen` CLI with an existing provider configuration or sign-in.                                             | `packages/harness-driver-qwen-code`   |
| TRAE CLI               | The `traecli` CLI with an existing sign-in and organization CLI access.                                        | `packages/harness-driver-trae`        |
| WorkBuddy              | A compatible CLI signed in to WorkBuddy on a local, single-account Runtime.                                    | `packages/harness-driver-workbuddy`   |
| Kimi Code CLI          | An existing or Runtime-managed `kimi` CLI with an authenticated Kimi account.                                  | `packages/harness-driver-kimi`        |

See the [v1.3.0 driver list](https://github.com/hi-harness/hi-harness/blob/v1.3.0/distributions/public/harness.build.json). For a custom build, check `distributions/public/harness.build.json` in your checkout.

## TRAE CLI

Development builds from `main` add the TRAE CLI driver (`packages/harness-driver-trae`) over ACP (`traecli acp serve`). TRAE CLI reuses the sign-in and configuration in `~/.trae/traecli.toml` and `~/.trae/cli/auth.json`. Run `traecli login` on the Runtime host to sign in. The Runtime can install a private copy of TRAE CLI 0.226.0 without changing the system `PATH`.

## WorkBuddy

The WorkBuddy driver (`packages/harness-driver-workbuddy`) uses a compatible HTTP ACP CLI. The Runtime checks its managed installation, the WorkBuddy desktop bundle and commands on the host PATH. Discovery checks the protocol and Chinese sign-in method without starting login. If the CLI lacks the requested `auto` or `fullAccess` mode, the driver requires `default` and handles approval requests through the host. The driver checks the effective mode again before sending a prompt. If the CLI cannot confirm a mode change, the turn stops. Use a private, single-account Runtime with local management access. The CLI owns its sign-in and native sessions. See [Set up WorkBuddy](../guides/runtime-model.md#workbuddy).

## Antigravity and Gemini CLI credentials

Antigravity and Gemini CLI can each use their own CLI sign-in or a Gemini API key.

In **Settings → Runtime**, an administrator can save a separate Gemini API key for each CLI. The Runtime checks the new key against the Gemini model catalog before replacing the previous key. If the check fails, the previous key stays in use. To verify a model response, send a message using that runtime.

Antigravity verifies keys in a temporary directory. Chats use the host’s permission rules and session history. Verifying or using a key leaves the host’s saved CLI sign-in method unchanged. Gemini CLI uses a separate settings and session directory while its key is active. For a custom catalog endpoint, set `GOOGLE_GEMINI_BASE_URL` for Antigravity or `GEMINI_API_BASE_URL` for Gemini CLI.

Saving, replacing, or clearing a key refreshes new connections for that CLI, including profiles with a custom executable path. Clearing the key restores the original CLI environment and leaves the other CLI unchanged. An existing CLI sign-in can work without a saved key. Settings shows an unverified sign-in when it cannot confirm that login.

## Kimi Code CLI

**Development builds** from `main` add the Kimi Code CLI driver (`packages/harness-driver-kimi`) over ACP v1 stdio JSON-RPC (`kimi acp`). It is not part of v1.3.0.

- **Managed installation and `PATH` reuse**: By default, the Runtime Service checks for an existing `kimi` installation on the service host’s `PATH` first, then managed installations and standard user directories (including `~/.kimi-code/bin`). If no usable CLI is found, an administrator can select **Install** in onboarding or **Settings → Runtime** to download the official standalone `kimi` binary from `code.kimi.com` with SHA-256 checksum verification, progress reporting, and cancellation without modifying the host `PATH`. If no CLI is installed yet, model list requests return HTTP 503 with `harness_cli_missing`. An explicit profile `command` bypasses discovery (`unavailable` if missing). Discovery verifies the ACP `initialize` handshake (`agentInfo.name === "Kimi Code CLI"`, protocol version `1`) without sending a prompt.
- **In-app browser sign-in and terminal fallback**: On a local, single-owner Runtime host, **Sign in to Kimi** launches `kimi login --region mainland-cn|global` to open the browser, displays the parsed verification link and device code as a fallback without double-opening the browser, terminates the login process on cancel or dialog close, and invalidates cached Kimi status and models without restarting the Runtime Service. On remote or headless hosts, run the copyable `kimi login` command on the service host and select **Check again** (changes to local Kimi credentials and configuration refresh cached connections automatically). Model discovery alone does not confirm prompt entitlement; `AUTH_REQUIRED` (`-32000`) during `session/prompt` maps to `model_authorization_failed`. Never share credential files or paste API keys into hi harness for Kimi.
- **Models and thinking**: Models and per-model `thought_level` options (for example `low`/`high`/`max` or `on`/`off`) are discovered dynamically. Model selection is applied before thinking level and confirmed from the returned `configOptions`.
- **Attachments, approvals, and cancellation**: Image blocks are gated on `agentCapabilities.promptCapabilities.image`; text attachments use `resource_link`. Tool approvals default to `ask` with one-time decisions (`allow_once` / `reject_once`). Cancellation stops active turns without leaving the session unusable. `session/fork` is not currently enabled.
- **Session recovery**: After a Runtime restart, Main Chat and Goal conversations open fresh native sessions and rebuild context from persisted hi harness history. Side Chats can reuse the previous `nativeSessionId` through the shared ACP adapter. A disconnect does not automatically replay a prompt with an uncertain outcome.
