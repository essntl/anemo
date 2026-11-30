---
type: spec
status: active
---
# Spec 31: Day plan & review

Approved 30 Nov 2026. A core feature that ties tasks, calendar, focus and Home into one loop: plan → do → log → look back. It must work well on phone, tablet and desktop (spec 28 layouts).

## 1. Settings (Settings → Day plan)
- Planning time per weekday, each day switchable. Shipped default for a new install: the whole feature OFF. When switched on: weekdays 08:00, weekend off. (Artem will set his own: Mon/Tue/Thu 07:30, Wed/Fri 08:00, weekend off. Don't hardcode that.)
- Evening log time: default 22:00.
- Weekly summary: Sunday, default 20:00, switchable.
- Reminder before timed tasks: default 5 min.
- Model: the automation model by default (selectable).
- Optional instructions document (link to a doc) the planning agent reads, e.g. a school timetable or preferences.
- A day that is off can still be planned by hand from the widget.

## 2. Morning: ask first, then plan
a. At the planning time, Anemo sends a notification "Plan your day". No model runs yet.
b. Tapping it (or the widget's "Plan today" button) opens the "Plan your day" sheet: a bottom sheet on phone, a dialog on desktop/tablet. Fields:
   - What's on today: free text, the main input.
   - Top 1–3 priorities: short text lines.
   - Available hours: one or more time ranges marked busy/free, prefilled from today's calendar events.
   - Pick tasks to include: a checklist of open tasks. Overdue tasks and yesterday's unfinished plan tasks are marked ("left from yesterday") and sorted on top. Nothing is pre-picked.
c. Submit → a planning agent run (server side, restricted tool allowlist: read tasks, events, the instructions doc, focus; create and update tasks; write the day document). It applies changes DIRECTLY, with no Apply step (submitting is the OK). All changes go through the normal activity log so they can be undone.
   - Existing tasks it schedules: due date = today, a due time, and a reminder (the setting, default 5 min).
   - New tasks where needed, tagged `day-plan`, in a project only if one obviously fits.
   - Untimed tasks for today: due today, no time.
   - It writes the day document (§5).
d. While it runs, the widget shows "Planning…" and refreshes when it's done.

## 3. During the day
- Reminders before each timed task (the existing task reminders).
- Island: the current task ("Work on artemk · until 10:30", with progress) or the next one ("Next: … at 15:30"), whenever focus or music aren't using it. A short visual alert when one block ends and the next starts.
- Midday check-in: a notification at the MIDPOINT between the start of the first timed task and the end of the last timed task of the plan. It says what's done and what's left. Tapping it opens a free-text re-plan box ("what changed?"). The agent then updates the rest of the day itself (moves, adds or drops tasks for the rest of today) and adds an "Update HH:MM" section to the day document. The same re-plan box is in the widget at any time. If the plan changes, the midpoint is recomputed. It fires at most once per day.

## 4. Evening log (automatic)
- At the log time, an agent run adds a Log section to the day document:
  - Done: completed plan tasks with focus minutes per task.
  - Not done: plan tasks still open, marked only; nothing is moved or rescheduled.
  - Extra: tasks completed today that weren't in the plan.
  - Totals: planned vs. done, focus minutes.
- Afterwards, an optional free-text note: the widget shows "Add a note about today" once the log exists, and the note goes into a Note section of the same document.

## 5. The day document
documents/plans/YYYY-MM-DD.md, one per day, with properties type: day-plan and date. Sections in order: Input (what the form said), Plan (a timeline of timed tasks, then a to-do list, linked to the tasks), "Update HH:MM" (zero or more), Log, Note. Plain Markdown the user can edit. Store the plan's structure (which tasks belong to which day's plan, planned times, the check-in state) in the database. History numbers come from the DB (tasks, focus sessions), never from parsing the text. Weekly summaries go in documents/plans/weekly/YYYY-Www.md (type: week-review). Register these property values the normal way.

## 6. Home: the "Today" widget
A built-in Home widget in the widget tray:
- Before planning: a "Plan today" button, plus a line if yesterday left unfinished plan tasks.
- After planning: a timeline of today's timed tasks (the current one highlighted, a now-line) and an untimed to-do list. Tasks can be ticked off in the widget. Each timed task has a "Start focus" button that starts the focus timer for that task.
- Actions: Re-plan (the free-text box), open the day document, and Add a note (after the log).
- Layouts per spec 28 (phone, tablet incl. sideways, desktop). Motion per spec 30 tokens.
- Notification links open Home with the right sheet/box already open (deep links, e.g. /?plan=form, /?plan=replan, /?plan=note).

## 7. History: "Days" view, next to the focus stats
- A month calendar/heatmap: each day coloured by done/planned ratio, unplanned days empty.
- The current and longest planning streak, counting only days that are switched on (off days don't break a streak).
- Planned vs. done and focus minutes per day and per week.
- Click a day → its day document. A week row links to its weekly summary.

## 8. Weekly summary (Sunday, default 20:00)
An agent run writes documents/plans/weekly/YYYY-Www.md with: days planned, done vs. planned, focus time, tasks pushed repeatedly (unfinished on 2 or more plans), and ONE honest observation (direct, no generic reassurance). It sends a notification with a link.

## 9. Safety rails
- Every agent run here has a fixed tool allowlist: no shell, devices, outward messages or deleting.
- Runs are quiet: they notify only as this spec says.
- Runs are logged with tokens and cost like other automation runs, within the usual caps.
- The whole feature is off by default.

## Out of scope (v1)
Calendar events as time blocks (the schedule is tasks with a due time), an Apply/preview step, moving unfinished tasks automatically, a nudge when a block passed and wasn't ticked off.

## Implementation notes
Filled in with the PR: see §10 below.
