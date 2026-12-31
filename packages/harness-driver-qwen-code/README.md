# Qwen Code Driver

Implements the `DriverPort` contract for Qwen Code (`qwen`) using its Agent Client Protocol (`qwen --acp`) stdio JSON-RPC server and an authenticated loopback HTTP MCP bridge for SDK extension tools.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Preserves Qwen Code's native authentication and provider configuration (`~/.qwen/settings.json`, environment variables, and `/auth`) and maps capability declarations, model selection, streaming updates, permission requests, cancellation, and session resume/load to `qwen --acp`.
