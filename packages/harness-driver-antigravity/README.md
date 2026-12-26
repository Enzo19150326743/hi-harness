# Antigravity Driver

Implements the `DriverPort` contract for Google Antigravity CLI (`agy`) using its Agent Client Protocol (`agy acp`) stdio JSON-RPC server and an authenticated loopback HTTP MCP bridge for SDK extension tools.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Native capability declarations, model catalog discovery, streaming updates, mid-turn steering, permission requests, cancellation, and session resume map directly to `agy acp`.
- Key verification runs in a temporary `--gemini-dir` with the same `--cli_dir_name` flag as chats. ACP `authenticate` persists the chosen method in the host’s login cache, so chats with a Runtime-managed key select `modelProvider: gemini` in a private, per-process `--cli_dir_name`. The driver copies host settings, including permission and sandbox rules, keeps native session history in place and removes the temporary settings when the process exits. The managed key travels only in the child environment. If a Runtime exits unexpectedly, the next managed session reclaims its settings after checking the owner process.
- Catalog requests use `GOOGLE_GEMINI_BASE_URL` or the default Gemini API endpoint. Discovery preserves native IDs and probes additional Gemini API chat IDs on a temporary ACP session. Incomplete pages are retried on the next discovery.
- The driver maps `ask` to `default` and `auto` to `accept-edits`. For `full`, it uses native Auto when available and grants one-time ACP approvals even when the peer only supports the default mode.
- In a host-managed Main or Goal workspace, a temporary workspace plugin forwards child `PreInvocation` and `Stop` activity over a private per-client channel. Only the matching active turn resets its idle timer. The driver shares the plugin across clients in that workspace, removes it on last close and reclaims abandoned copies on the next managed open. User hook files stay in place. A CLI without plugin hooks or a child that remains silent for the full idle interval can still time out.
- Prompt attachments support `resource_link` blocks and `image` blocks when the peer advertises `promptCapabilities.image`.
