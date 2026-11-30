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

## 10. Implementation notes (PR, 30 Nov 2026)

Where it lives: backend `features/day_plan/` (models, service, runs, firings, history,
document, timing), `tools/builtin/day_plan.py`, migration 0094; frontend `features/dayplan/`,
the widget case in `HomePage`, the Island, `Stats → Days`.

- **Runs.** Each run is an ordinary automation run of one of three built-in automations Day
  plan keeps (`created_by` `dp.plan` for planning and re-planning, `dp.log`, `dp.week`), so
  runs are in the run log with tokens and cost and under the usual caps (Settings >
  Automations, plus any cap set on the automation itself). Before every run Day plan sets
  their fixed parts again (tool list, never asks, notifies nobody, off, no schedule, the
  model from Settings > Day plan), whatever was changed on the Automations page. They can't
  be run by hand (`automation_builtin`). `automations.start_run()` gained `prompt` and
  `options` for this.
- **Tools.** Read: `list_tasks`, `get_task`, `list_events`, `get_event`, `read_document`,
  `get_focus_stats`, `list_focus_sessions`, `get_current_time`; plus one writing tool per
  automation: `set_day_plan`, `write_day_log`, `write_week_review`. They work only in Day
  plan's own runs (the run's options say the day and kind) and are offered to no other run.
  Their capability `dayplan.write` is always allowed: switching the feature on and sending
  the form is the OK (spec §2c), and they can change only the day's plan tasks (through
  the tasks service: activity log, undo, attributed to the run) and the day's documents.
- **Numbers from the DB.** The Log and the weekly summary's facts are written by the server
  from the plans, tasks and focus sessions; the model adds at most a two-sentence comment
  (log) and the one honest observation (week). The prompts also carry the facts.
- **Timing.** A periodic task of the worker's scheduler (every 30 s). Each step is claimed
  once per day (week) in the `reminders` table, as task reminders are. A step more than
  an hour late is skipped. "Pause all" stops the runs, not the notifications. The morning
  notification and the check-in are notifications of kind `reminder` (they go where
  reminders go); the weekly one is `automation`.
- **Midpoint** is computed from the plan as it is at each tick, so a re-plan moves it. A
  timed task without an end counts as 30 minutes. A plan made after its own midpoint gets no
  check-in.
- **Re-plan drops** give a task back the due date, time and reminder it had before the plan.
  Untimed plan tasks get no reminder.

### Deviations
- **Deep links are `/home?plan=form|replan|note`**, not `/?plan=…`: `/` is the start page
  (a new chat, or a one-time redirect to Home that drops the query).
- **The widget is "Day plan" (id `plan`)**: the id and name `today` were taken by the
  existing Today widget. It waits hidden in the tray; switching the feature on in Settings
  shows it, just before Today.
- **The `date` front-matter key is not a registered property**: a built-in "date" property
  would appear on every task, event and document. `type: day-plan` / `week-review` are
  registered (BUILTINS, and migration 0094 for existing installs); `date:` is kept in the
  front matter as plain text, which the properties index leaves alone.
- **The weekly summary is skipped for a week without a planned day** (nothing to sum up,
  and runs stay quiet).
- **Streaks use today's weekday switches** (their history isn't kept), plus the date
  overrides of §11 (kept for this reason, past ones included).
- **The Days view is a view of Stats** (`/stats?view=days`), next to the focus stats.
- **The Island** shows the plan below focus and music and above plugin activity; tapping it
  opens Home (it has no controls of its own).

### Decisions (Artem's review, 30 Nov 2026; these were the open questions)
- **Built-in automations** stay visible on the Automations page, in a section of their own,
  "Built-in", under the user's automations. Their run log, cost and caps stay reachable
  (Edit); they have no on/off switch, no Run now and no Delete, and stay locked as before
  (their fixed parts are set again before every run; the API refuses Run now).
- **No gaps in the history.** When the evening log's run fails, is cancelled, or ends without
  writing (no model, a cap, an error), the server writes the Log from the facts anyway, with
  a line "_No comment from the assistant: <why>._". The same for the weekly summary (the
  facts, and "_No observation from the assistant: <why>._" instead of the observation, and
  its notification). While automations are paused no run starts, and the facts are written
  straight away ("automations are paused"). The worker's tick looks for such runs of the
  last three days (`firings.fill_gaps`).
- **Streaks**: a day planned on an off weekday counts (a bonus day). Days that are off (their
  weekday, or skipped by an override) and weren't planned never break a streak.

## 11. One-off schedule changes (date overrides)

For days that break the weekly pattern (school starts later, a holiday, a sick day, an extra
working Saturday), without touching the weekly times.

- An override covers one date or a range of dates (both ends included) and either sets
  another planning time or skips. A skipped day gets no morning prompt and counts as an off
  day (it never breaks the streak). Another time on an off weekday turns that date on.
- After its dates the weekly times apply again by themselves. Past overrides are kept (not
  cleaned up): the history and the streak still need to know which days were skipped. The
  lists show only the current and upcoming ones; the timing ignores past ones.
- **Overlaps are refused** by the API (409 `override_overlap`): remove the old change first.
  (Should two ever overlap, the newest wins in `timing.change_for`.) A change can't end before
  it starts, lie wholly in the past, or last more than 366 days.
- The midday check-in and the evening log follow whether the day was actually planned, as
  before: an override changes only the morning prompt and whether the day counts as on.
- API: `GET/POST /api/day-plan/overrides`, `DELETE /api/day-plan/overrides/{id}`; `next_prompt`
  on `GET /api/day-plan/today` is the next morning prompt with the overrides applied (today's
  while its time is ahead and the day isn't planned; None while the feature is off).
- UI: the widget's "Next prompt: Tomorrow 07:30 · Change" line (hidden while the feature is
  off) opens the change sheet (a bottom sheet on a phone, a dialog from `md` up): a date or a
  range, then "Different time" or "Skip", and the current and upcoming changes with a remove
  button. Settings → Day plan has the same list under "Upcoming changes", with an add button.
- Stored in `day_plan_overrides` (part of migration 0094, which wasn't merged yet).
- **No agent tool** ("skip planning Thursday" in chat) in this round: every tool offered to
  chats goes into each request's tool list, whose size budget is nearly used up, and it would
  need a permission category of its own. The API is there for one later.
