# Approvals and permissions

There are three decisions you may encounter: letting a connector read a source, allowing a runtime tool to act, and answering a question about a tracked task.

## Answer a task question

Open the task awaiting a decision. Read the question, the assistant’s proposal and what it intends to do next. In this example the checksum has been verified and the assistant asks whether to publish a release checklist.

![A task asks whether to publish the release checklist and offers feedback or confirmation.](../assets/approvals/example.png)

_The proposal and next action are visible before you answer. Include feedback if you want the plan changed._

Choose **Confirm and continue** to approve the proposed next step, or give feedback and request changes. Reopen the task if the result is uncertain. Check whether your reply was saved before submitting another decision.

## Grant source access

Review the provider account and the requested scopes when connecting a source. Disconnecting collection for one assistant and revoking the provider’s credentials have different effects. The [Feishu walkthrough](sources.md) shows both.

## Review a runtime request

Read the tool, command or file target before approving. Pi’s ask mode can request approval for commands and file writes. A task confirmation answers a workflow question; the runtime can still ask separately for permission to perform the underlying operation.

On macOS and Windows, open the pet panel to review a short command or an app control request. For a command, **Approve once** allows that command only. For app control, it allows viewing and controlling the named app until the current run ends. Choose **Review request** to open the conversation for details, other permission options, or a request that needs more input.

## Escalate unanswered approvals with urgent phone calls

Urgent phone calls are off by default. When you are away from your computer, you can configure hi harness to call your verified phone number if an approval sits unanswered past a delay or when you ask to be called for a specific urgent alert.

1. Open **Settings → Output rules → Urgent phone calls**.
2. Configure your own outbound voice provider (**Twilio Voice** with Account SID, From number, and Auth Token, or a **Custom HTTP Webhook** endpoint with an optional status polling URL). Secrets are stored per provider destination in the local credential store and are never returned to the UI.
3. Enter your phone number in E.164 format (for example `+14155550199`), request a verification call, and enter the 6-digit code to verify ownership. Changing the phone number, voice provider, or destination account/endpoint clears verification, removes old destination credentials, and turns calls off until you verify again.
4. Enable urgent phone calls, choose which events warrant a call (such as unanswered approvals with a wait time, or urgent alerts), and configure quiet hours.

You can also ask in chat—for example, _"If this task needs my approval and I haven’t responded in 10 minutes, call me."_ By default, a chat-requested approval watch applies only to the current task run and expires automatically when that run finishes.

- If you handle the approval before the delay expires, hi harness cancels the scheduled call automatically.
- Spoken prompts stay brief and omit sensitive task content, including when a call reaches voicemail.
- Answering a phone call never approves a task; details and approval controls remain in the original conversation.
- If a call fails or goes unanswered, the original notification stays available and the call outcome is recorded under **Recent phone calls**.
