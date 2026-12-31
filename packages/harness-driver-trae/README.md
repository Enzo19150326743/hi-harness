# TRAE CLI Driver

Implements the `DriverPort` contract for TRAE CLI (`traecli`) using its Agent Client Protocol (`traecli acp serve`) stdio JSON-RPC server and an authenticated loopback HTTP MCP bridge for SDK extension tools.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Preserves TRAE CLI's native authentication and configuration (`~/.trae/traecli.toml`, `~/.trae/cli/auth.json`, and `traecli login`) and maps capability declarations, model and reasoning effort selection, streaming updates, permission requests, cancellation, and session resume/load to `traecli acp serve`.
