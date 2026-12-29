# Runtime support

hi harness v1.3.0 includes eight harness drivers. Development builds from `main` also add TRAE CLI (`traecli`). OpenCode 1.x and 2.x share one driver. Choose any of them for Main Chat once you’ve set it up.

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
| TRAE CLI               | The `traecli` CLI with an existing sign-in and organization CLI access.                                        | `packages/harness-driver-trae`        |

See the [v1.3.0 driver list](https://github.com/hi-harness/hi-harness/blob/v1.3.0/distributions/public/harness.build.json). For a custom build, check `distributions/public/harness.build.json` in your checkout.

## TRAE CLI

Development builds from `main` add the TRAE CLI driver (`packages/harness-driver-trae`) over ACP (`traecli acp serve`). TRAE CLI reuses the sign-in and configuration in `~/.trae/traecli.toml` and `~/.trae/cli/auth.json`. Run `traecli login` on the Runtime host to sign in. The Runtime can install a private copy of TRAE CLI 0.226.0 without changing the system `PATH`.

## Antigravity and Gemini CLI credentials

Antigravity and Gemini CLI can each use their own CLI sign-in or a Gemini API key.

In **Settings → Runtime**, an administrator can save a separate Gemini API key for each CLI. The Runtime checks the new key against the Gemini model catalog before replacing the previous key. If the check fails, the previous key stays in use. To verify a model response, send a message using that runtime.

Antigravity verifies keys in a temporary directory. Chats use the host’s permission rules and session history. Verifying or using a key leaves the host’s saved CLI sign-in method unchanged. Gemini CLI uses a separate settings and session directory while its key is active. For a custom catalog endpoint, set `GOOGLE_GEMINI_BASE_URL` for Antigravity or `GEMINI_API_BASE_URL` for Gemini CLI.

Saving, replacing, or clearing a key refreshes new connections for that CLI, including profiles with a custom executable path. Clearing the key restores the original CLI environment and leaves the other CLI unchanged. An existing CLI sign-in can work without a saved key. Settings shows an unverified sign-in when it cannot confirm that login.
