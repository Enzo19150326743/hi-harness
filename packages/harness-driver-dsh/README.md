# DeepSeek Harness driver

The Runtime Service launches `dsh --profile acp` on the service host. Configure the native DeepSeek provider there. `cwd` sets the workspace for a new session. Use `command` and `commandArgs` to select an existing executable or a Node binary and its installed DSH entry point. The default executable is `dsh`.

The driver checks the ACP handshake, creates a native session, and delivers its committed assistant text and tool updates to the conversation. The server advertises persistent session resume independently of transcript replay. The official distribution provides this interface through the `@deepseek-ai/dsh` npm package.

When a chat references another session, the driver verifies the selected native ID through ACP and reads that session’s log on the Runtime Service host. The reference contains the user’s text and the assistant’s committed replies in order. DSH stores adjacent ACP text blocks together, so a native user message can also contain instructions supplied by its original client. Preparing a reference leaves the source session closed or active as it was.

The model catalog uses the session's ACP model option. Preserve the returned model ID verbatim when selecting a model for a new or resumed session.

[DeepSeek ACP protocol](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md) · [DriverPort](../harness-adapter/driver-api.html)

With DSH installed, run `HH_NATIVE_DSH=1 node --test packages/harness-driver-dsh/tests/conversation.native.test.mjs` after building the Adapter. Set `HH_DSH_COMMAND` for a non-default executable. The test uses a temporary DSH home and a loopback model endpoint to check the streamed reply and resume across processes.
