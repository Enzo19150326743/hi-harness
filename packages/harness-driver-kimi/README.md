# Kimi Code CLI Driver

Implements the `DriverPort` contract for Kimi Code CLI (`kimi acp`) over Agent Client Protocol (ACP) v1 stdio JSON-RPC by extending `AcpDriver` from `@hi-harness/harness-adapter/driver-acp`.

## Architecture

`KimiDriver` extends `AcpDriver` rather than `AcpSessionDriver` because `AcpDriver`:

- Uses the official `@agentclientprotocol/sdk` stdio JSON-RPC transport and loopback HTTP MCP tool server instead of a separate custom transport.
- Supports `modelSpecificEfforts` probing so each dynamically discovered model retains its own `thought_level` options (for example `low`/`high`/`max` vs `on`/`off`, regardless of config ID such as `thinking`).
- Applies `model` selection before `thought_level`, verifies returned `configOptions` after each `session/set_config_option` call, and rolls back on failure.
- Negotiates `session/resume` (preferred, restores configuration without replay) over `session/load` (fallback, replays history) from advertised capabilities and ignores replayed `session/update` notifications while binding.
- Maps JSON-RPC `AUTH_REQUIRED` (`-32000`) during `session/prompt` to `model_authorization_failed` and propagates `-32000` errors from `session/new`, `session/resume`, and `session/load`. In live Runtime mode (`probeOnly !== true`), `describe()` verifies model catalog availability so signed-out installations report an actionable `unavailableReason` before opening a chat, while CLI installation discovery uses `probeOnly: true` to check `initialize` alone.
- Returns `unknown` on timeout or disconnect without automatically redispatching prompts.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Always appends `acp` after caller-supplied `commandArgs` (default executable: `kimi`).
- Does not hardcode model lists, reasoning efforts, or credentials.
- Enables `capabilities.permission = true` so `AcpTurn` handles `session/request_permission` strictly with one-time decisions (`allow_once` / `reject_once`) and cancels unauthorized, unmatched, or aborted requests. The driver does not switch Kimi's `mode` option to `yolo`.
- Gates HTTP MCP tools on `agentCapabilities.mcpCapabilities.http` and image blocks on `agentCapabilities.promptCapabilities.image`.
- `supportsFork` remains disabled until live `session/fork` semantics are verified.
- After a Runtime restart, Main Chat and Goal conversations rebuild context from persisted hi harness history in a fresh native session. Side Chats can resume their existing native session through the shared ACP adapter.

## References

- [Kimi Code CLI ACP reference](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html)
- [DriverPort](../harness-adapter/driver-api.html)
