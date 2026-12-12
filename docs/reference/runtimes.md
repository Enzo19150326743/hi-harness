# Runtime support

Compare the drivers selected in the hi harness build.

## Desktop choices

Codex can reuse a working local setup. The Pi driver connects to a compatible Pi CLI and needs an accessible model. OpenClaw and OpenCode require their respective runtime connections.

## Available actions

Driver selection makes a runtime available for configuration. Its live capabilities determine whether a particular session supports an action. Inspect them before relying on that action in an integration.

## Bundled drivers

| Driver      | What you provide                                                               | Reference module                      |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| Codex       | A working Codex setup and authentication for the intended account.             | `packages/harness-driver-codex`       |
| Pi          | A compatible Pi CLI on the service host and a reachable model.                 | `packages/harness-driver-pi`          |
| OpenClaw    | A reachable Gateway and the agent/profile binding required by the integration. | `packages/harness-driver-openclaw`    |
| OpenCode    | A working OpenCode runtime and the connection information for its profile.     | `packages/harness-driver-opencode`    |
| Antigravity | An installed Antigravity CLI (`agy`) and an authenticated local session.       | `packages/harness-driver-antigravity` |
| Claude Code | An installed Claude Code CLI (`claude`) and an authenticated local session.    | `packages/harness-driver-claude-code` |

The build selection is in `distributions/public/harness.build.json`. Check the active driver’s capability response for the session and runtime version you actually use.
