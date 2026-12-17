# Use the Harness Adapter

Use the adapter when your application needs an agent runtime directly. Use the client SDK when you need product records such as goals, tasks and progress in a running hi harness service.

## Caller contract

| Operation                               | Input                                                                          | Return or responsibility                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `createHarness`                         | Selected driver name and that driver’s configuration.                          | A harness instance. The caller that creates it owns disposal.                               |
| `describeActions`                       | Context for the action you want to take.                                       | Action availability and constraints. Check this before offering an operation in your UI.    |
| `createConversation`                    | Optional session options, including working directory or model when supported. | A session with its adapter identity. Use it for subsequent operations.                      |
| `run`                                   | Session ID, input text and optional run options.                               | A `RunResult`. Handle `completed`, `failed`, `cancelled` and `unknown`.                     |
| `getSession`, `closeSession`, `dispose` | The session or harness owned by the caller.                                    | Inspect an uncertain outcome before closing the session. Release the harness when finished. |

## Runtime instructions in OpenCode 2.x and DeepSeek Harness

These ACP drivers send `systemPrompt` as part of a native user message. A confirmed delivery carries over to later turns and OpenCode forks. After detecting successful context compaction, the driver sends the current instructions with the next prompt.

If a turn ends with `unknown`, a partial reply alone cannot confirm that the CLI saved the instructions. When resuming after a restart or an uncertain delivery, the driver checks the native session’s history. OpenCode checks the fork’s own history if the parent’s delivery is uncertain. If the driver cannot verify delivery, it includes the instructions with the next prompt without replaying the interrupted turn.

Call `setSessionSystemPrompt` between turns to replace the instructions. Passing an empty string withdraws the previous instructions on the next turn if no extension supplies instructions. Earlier messages remain in the native history.

## Continue an OpenCode 1.x side chat

After closing the current binding, call `continueConversation(nativeId, { purpose: 'sidechat', model: { provider, id } })` with the same working directory, tools, instructions and extensions. The driver checks those settings against the original session and sends the selected model on the next message.

## OpenCode tool arguments

OpenCode publishes tool arguments from the registered JSON Schemas. A string field can declare `format: "uri"` or combine multiple patterns with `allOf`. Local references can point to either draft-07 `definitions` or `$defs`, including recursive definitions. The native tool host validates each call against the original schema.

## DeepSeek Harness attachments and history

In a main or side chat using DeepSeek Harness, open **+ → More chats** under DeepSeek Harness to browse the selected profile's native sessions by project. Selecting a session adds a read-only snapshot of its user and assistant text from the DSH session log on the Runtime host. The message includes the first 3,000 characters and a path to the complete snapshot. A missing or unreadable log prevents the reference from being added.

DSH can receive a file as an ACP resource link. For a PNG added or dropped into the composer, HH sends inline image data when the route advertises image input. Otherwise DSH can use its native image reader on the validated attachment in the workspace.

## Interpret the result

A lost connection can leave the caller uncertain whether a tool produced a side effect. Preserve the session and run identity. Use the driver’s reconciliation capability if available. Repeating an instruction that may already have succeeded could perform it twice.

## Recover child results

After recording a child result, keep its native ID with that child thread. Call `await harness.readSubagentResultsSince(childThreadId, lastResult.nativeId)` to read later terminal turns, oldest first. This read does not resume the child or send a prompt. Codex uses turn IDs and OpenCode 2 uses idle record IDs.

An empty array confirms the anchor is current. `undefined` means the driver lacks range reads. Use `readSubagentResult` for the latest result. For `null`, keep the checkpoint and retry later because the history is active or unverified.

If the search ends without the anchor (up to 16 Codex pages or 512 OpenCode records), a verified terminal tip yields `{ status: 'gap', latestNativeId }`. Record the gap. Only accept the latest result if an independent read confirms the same native ID. Earlier missing turns cannot be inferred. Check ownership and persist results before advancing the checkpoint.

## Read subscription limits

Call `await harness.readRateLimits()` on a connected harness. Each window includes `remainingPercent` and may provide a model or limit name, `windowMinutes`, and `resetsAt` in Unix seconds. Codex reads the current account's limits from its app server. Drivers without a quota source return an empty list. Display missing data as unavailable and keep the provider's limits separate from local token accounting.

## Choose a reference module

Read `packages/harness-adapter/api.html` for the caller API and `packages/harness-adapter/driver-api.html` to implement a driver. Both manuals include an English view. In the same directory, `examples/` contains runnable examples and the README explains how to pack the adapter from a checkout. Driver-specific configuration is owned by the relevant `packages/harness-driver-*/src/contract.ts`. The public driver selection is in `distributions/public/harness.build.json`.

To track a mid-turn instruction, call `harness.steer(runId, instruction, { inputId, attemptId })`. Keep observing that run for a matching `steer.updated` event if delivery is unknown. Keep the same input identity across retries. Use a new attempt ID only after confirmed non-delivery. The run can finish successfully or fail independently of the input receipt.
