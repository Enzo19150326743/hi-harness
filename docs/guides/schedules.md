# Schedule a check-in

Ask the assistant to return to a particular goal at a particular time. Use the goal conversation so the check-in has the right destination.

If a reply is lost, the assistant can retry creating the schedule or publishing a goal update in the original conversation. For example, use the same `retryKey` of `release-2026-12-18` from the first call with unchanged details. A new request needs a new key. Without a key, retries only share an identity within the original tool call.

## Describe the work and the time

For example, in **Friday release**, ask: “This Friday at 4 pm London time, review this goal’s open tasks and publish what still blocks the release.” Use an explicit date if “Friday” could mean two dates. Name the timezone and the result you want.

## Inspect the saved schedule

Open the goal details and choose **View rules, tasks, and schedules**. The list shows active one-time schedules first, then recurring schedules, then paused schedules. Each group shows the most recently created schedule first. Expand **History** to see completed and canceled schedules in the same order. Open an entry to check its frequency, next run, timezone, and delivery destination.

The built-in **Goal check-in** runs at 11:30 and 19:30 each day in the schedule’s time zone. Existing check-ins on the original five-times-a-day schedule adopt these times on upgrade. Custom times and instructions are preserved.

Built-in titles and instructions follow the app display language. For example, **Daily chat review** appears as **【每日沟通复盘】** in Simplified Chinese. A display-language change preserves instructions you have edited, the schedule time, and its paused state. When you ask the assistant to create a schedule, it follows your conversation language or a language you specify.

![A one-time schedule named Review open tasks for Friday release, with the next run at 16:00.](../assets/schedules/example.png)

_The example is a single check-in. Confirm the next run and timezone before relying on it._

## Check the outcome

If a one-time reminder misses its start window, its history entry and details show **Missed (did not run)**. **Triggered** means the queue accepted the reminder. It does not confirm that the assistant completed the task.

Keep the local service available. After the scheduled time, open the goal conversation and its activity to see what happened. A scheduled run and a task deadline are separate: setting a deadline records when work is due. A scheduled instruction tells the assistant what to do. If no update appeared, check the goal’s state, the schedule and the selected runtime.
