# Memory and history

When you return to a release, the right place to look depends on what you want to recover.

| What you remember               | Where to look                      | Example                        |
| ------------------------------- | ---------------------------------- | ------------------------------ |
| Something you said              | The conversation where you said it | “Use the Friday build record.” |
| A result the assistant recorded | **Progress** in the goal           | “One release check remains.”   |
| A reusable fact or preference   | The memory library                 | “List remaining checks first.” |

## Find a saved preference

Open **Memory**, choose **Memory library**, and search for a distinctive part of the title. In this example, find **Friday release updates**. Open the entry and check its text, type and scope before assuming it applies to another goal.

![The memory library shows a Friday release updates preference about listing remaining checks first.](../assets/memory/example.png)

_The entry describes how to present future updates. The release’s current checklist lives in its goal._

## Set a reply language

A new assistant starts with an `AGENT.md` persona in the app display language, with English as the fallback. Later edits follow your communication habits. For example, with an English interface, say “Please use Simplified Chinese from now on” to get Chinese replies and newly generated Tasks. Changing the display language preserves your existing persona.

## Change a memory from chat

With Memory enabled, you can ask the assistant in main chat or a side chat to save, correct, or forget an entry in its local memory library. For example, say “Remember that my release updates should start with open checks.” Later, say “Change my release update preference to list blockers first” or “Forget my release update preference.” If several saved entries match, specify which one you mean.

Open **Memory → Memory library** to see the result. Forgetting a saved entry removes it from the library and recall.

## When new information answers an earlier question

With local Memory and event processing enabled, a new message from a connected source can help Main answer an earlier question or suggest a next step for a meeting decision. For example, if your interview plan was waiting for an interpreter, a confirmed time slot can make a shorter pilot possible. You do not need a new Goal.

If you change or delete a saved check while a private update is waiting, Main skips the update when it can link it to that outdated check. Moving the same check to another source counts as a change even if you keep the wording. Renaming the group or the saved check keeps the binding. Switching back to an earlier source does not resend its old reminders. If the update is already in the chat, it stays there, but a pending desktop notification can still be stopped.

You can also tell Main how you check a recurring report. For example, “For Harbor bids, always include required first-year fees.” If a new Harbor quote reverses which supplier costs less, Main can privately show the comparison. A routine result or a quote with missing figures should stay quiet.

Suppose you later ask Main to include installation costs as well. When another Harbor quote arrives, Main can use the revised check even if you have worked on other projects since then. It matches project names or codes before looking up saved checks.

Main checks a limited set of direct questions, saved checks and confirmed event notes from the last two weeks. A saved check tied to a verified source can also be found after that window, even in a new Main conversation. Matching context may go to the configured model for routing and a private reply. A shared topic alone is insufficient. The usual notification review still applies. This feature does not poll for news, book a slot, create a document or post to a group.

To limit a check to one group, quote a Main Chat update from that group and say which check belongs there. For example, “Only in this group, include installation in Harbor bid comparisons.” Main can reuse the group behind that update without asking you to select it again. A group rename keeps the link. Another group with the same name does not match. If you correct the check using a shorter project name, Main keeps the group restriction when the project code is unambiguous. A reminder that combines several updates can establish a group only when the delivered content points to one source.

If you correct a check for the same project while quoting another group, the original group still applies unless you change the restriction. To apply a check to all groups, ask in Main chat. Only your own verified instructions can enable that option. A Goal report can include an event ID for lookup, but that ID alone cannot activate a group check.

You can also follow up on an event from Activity. For example, “Only on this document, flag changes to the Harbor delivery date.” A channel can identify a document, an email or a thread. If it only identifies one email, a later email with the same subject is not a match.

When you select an event with a saved decision, Main receives its original text and event ID alongside the earlier decision requests. Even if two groups have the same name and post identical messages, the selection identifies one event.

Quoting alone does not limit a check. If a source restriction is recognized but the source cannot be verified, the saved check stays out of automatic follow-ups. An inactive Goal in the original or current Main conversation also stops a matching source check when it can be identified by its title or a distinct project code. Older checks without a saved source keep their previous behavior. You can still look up your own notes directly.

## See which memories were recalled

When Main chat adds memories to a reply's context, **Memories in context** appears below the reply with the entry count. Expand it to see titles and excerpts. **Local memory** comes from the connected Runtime's memory store. **Remote memory** comes from a connected memory backend.

When you ask a question in Main chat or the app resumes an interrupted reply, the Runtime skips a matching memory if the current model session received it within the last 6 turns and 30 minutes. If the Runtime starts a new model session or the context is compacted, it checks which memories are still relevant and can include them again. Automatic events and background tasks keep their conversation-wide deduplication window across restarts.

If you change a local memory from “paid accounts” to “all accounts” and then back to “paid accounts”, the earlier wording can appear again as soon as the correction is relevant. Saving the same wording again does not reset the window.

If you edit or delete a local memory while the assistant is assessing its relevance, the assistant skips the outdated excerpt when it checks the version before adding it to the reply context. The updated memory can be recalled on a later turn. Earlier messages stay in the conversation.

An arrow marks entries you can open in the memory library. If a detail fails to load, select **Retry** in the dialog to reload it.

## Get suggestions from recent memories

With Memory enabled, **Ideas → Suggested for you** can show up to two follow-ups based on memories that changed in the past seven days. If fewer than three eligible memories are available, the app skips generation and can check again on a later refresh that day, after at least a minute. If generation fails or returns no suggestions, the app does not try the model again that day.

## Review what is stored

Open an entry to inspect details and available sources. Use the conversation history when you need the original exchange. A model reply does not by itself establish that a new memory entry was saved. For sensitive material, also check which model provider is selected: locally stored records and content sent to a provider are separate concerns.
