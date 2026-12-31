# Schedule a check-in

Ask the assistant to return to a particular goal at a particular time. A check-in created in a goal conversation goes there by default. You can schedule new check-ins for active or paused goals only.

## Describe the work and the time

For example, in **Friday release**, ask: “This Friday at 4 pm London time, review this goal’s open tasks and publish what still blocks the release.” Use an explicit date if “Friday” could mean two dates. Name the timezone and the result you want.

## Inspect the saved schedule

Open the goal’s details and find **Schedules**. The list shows active one-time schedules first, then recurring schedules, then paused schedules. Each group shows the most recently created schedule first. Expand **History** to see completed and canceled schedules in the same order. Open an entry to check its frequency, next run, timezone, and delivery destination.

Open a schedule assigned to a goal to see runs from its current target conversation. Running entries refresh automatically. When editing a built-in schedule, the text field contains the full instructions. Changing the time zone updates an unchanged check-in template and preserves custom instructions. A trigger with no recorded result has an unconfirmed outcome. Choose **Edit** to open **Edit schedule** and change the instructions or timing. Use the switch beside the title to pause or enable the schedule, then save the change. Saving keeps previous runs and does not trigger a new one.

Choose once, daily, Monday to Friday, weekly, monthly, a fixed interval, or a custom cron expression. For weekly and monthly schedules, select one or more days. Choose **Add time** to run the same task at several times. For example, 11:30 and 18:15 on a daily schedule produce exactly two runs each day. Months without a selected date skip that date. Check the time zone and upcoming runs before saving. Fixed intervals measure elapsed time from saving a new interval or resuming the schedule.

If you try to move a check-in to a completed or canceled goal, or to a conversation the assistant cannot find or access, the schedule keeps its current destination. You can move a check-in to a paused goal. Delivery waits until the goal resumes.

The built-in **Goal check-in** runs at 11:30 and 19:30 each day in the schedule’s time zone. Existing check-ins on the original five-times-a-day schedule adopt these times on upgrade. Custom times and instructions are preserved.

Built-in titles and instructions follow the app display language. For example, **Daily chat review** appears as **【每日沟通复盘】** in Simplified Chinese. A display-language change preserves instructions you have edited, the schedule time, and its paused state. When you ask the assistant to create a schedule, it follows your conversation language or a language you specify.

![A one-time schedule named Review open tasks for Friday release, with the next run at 16:00.](../assets/schedules/example.png)

_The example is a single check-in. Confirm the next run and timezone before relying on it._

## Check the outcome

Opening a different goal does not move a queued check-in. Before starting, the assistant checks the original goal’s rules and open tasks again. For example, if you change a threshold from 82% to 75%, a check-in that asks for the current threshold gets the updated rule. If you wrote “use 82% for this check” in the schedule, those words stay in the instructions.

A paused goal waits for you to resume it. A completed or canceled goal skips the pending check. After a restart, the service refreshes a check it had prepared but had yet to submit. If submission may already have happened, it checks the original run to avoid repeating the work.

If you move a recurring check-in you created from a goal to Main, a delivery already in progress still retries at the original goal. If the goal ends and that delivery is canceled, future check-ins continue in Main.

If a one-time reminder misses its start window, its history entry and details show **Missed (did not run)**. **Triggered** means the queue accepted the reminder. It does not confirm that the assistant completed the task.

Keep the local service available. After the scheduled time, open the goal conversation and its activity to see what happened. A scheduled run and a task deadline are separate: setting a deadline records when work is due. A scheduled instruction tells the assistant what to do. If no update appeared, check the goal’s state, the schedule and the selected runtime.
