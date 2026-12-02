# Spec 36 · Planning that keeps up with the day (round 5, §5.3, first part)

Part of spec 33 (phase 5). Approved with it on 30 Nov 2026. This is the first part of
§5.3. What is left for a later round is listed at the end.

## What and why

The Day plan agent did all of the planning. Each morning it read the form and set due
times by itself, which cost tokens for work a few rules can do. Re-planning sometimes
made a second task: on 30 Nov "Polish Anemo (continued)" appeared next to "Polish
Anemo". Every re-plan also wrote the whole list again under a new "Update HH:MM"
heading, so the day document grew with copies.

## Estimates and do-dates

- A task gets two optional fields: an **estimate** (`estimate_minutes`, 1–1440) and a
  **do-date** (`do_date`, the day you mean to work on it). The do-date is separate
  from the **due date**, which is the deadline. Migration 0097.
- **Where they are set:**
  - the task dialog ("Do on", "Estimate");
  - the task tools (`create_task`, `update_task`), whose task lines show "do on …" and
    "takes N min";
  - Capture's `~45m`, which sets a task's estimate as well as an event's length.
- A repeating task's next copy keeps the estimate.
- A task without an estimate counts as **30 minutes** when planning.

## The draft without a model

`day_plan/draft.py`. `schedule()` is a pure function; `draft()` gathers its inputs.

- **The free time:**
  - It starts from the working hours in the settings (default 09:00–17:00). If the
    form has free hours, those are used instead.
  - It leaves out the form's busy hours and today's timed calendar events. Events from
    a subscribed calendar that is set "not busy" don't count as busy (spec 35).
  - It leaves out the time before now.
- **The tasks:**
  - With no pick, it takes the open tasks that matter today: overdue, due today, done
    today (by do-date), left over from yesterday's plan, important (priority 2 or 3),
    or due within a week.
  - Tasks whose do-date is a later day are left out.
  - If you picked tasks, it uses exactly those.
- **The order:** the urgent ones first (overdue, due today, done today, left over),
  then higher priority, then the nearer deadline, then the nearer do-date.
- **Fitting them in:**
  - Each task goes into the earliest gap where it fits. Blocks start on a multiple of
    five minutes.
  - Important tasks try the **focus hours** first (default 09:00–12:00; they can be
    switched off).
  - A block is at most the **longest block** (default 90 min). A longer task gets one
    block today, and the rest is shown as "left for another day".
  - Each block is followed by a **break** (default 10 min).
  - A task that fits nowhere is listed under "No room".
- **Cost:** no model and no tokens. It is one query each for the tasks, yesterday's
  plan and the events, well under the 300 ms target.

API:
- `POST /api/day-plan/draft` (`DraftIn`: hours, task_ids) returns `DraftOut`: the
  blocks, what was left out, the free minutes and the planned minutes. Nothing
  changes.
- `POST /api/day-plan/draft/apply` (`DraftApplyIn`: the items) makes the draft today's
  plan, without a run.
  - It goes through the same `apply_plan` as the agent's `set_day_plan`, so the tasks
    get today's times and reminders and the day document gets its timeline.
  - If the day is already planned, applying again counts as a re-plan.
  - While a run is working on the day, it returns 409 `day_plan_busy`.

**Settings → Day plan → Hours and blocks:** working hours, focus hours (on/off and
the times), longest block and break. They are new fields of the `day_plan` settings
section, with defaults, so no migration is needed.

## The planning agent starts from the draft

- "Plan my day" builds the draft from the form's hours and picked tasks and puts it in
  the run's prompt, one line per block ("09:00–09:30 [id] Call the bank").
- The rules ask the agent to keep the draft's times unless something you wrote calls
  for a change, and to say what it changed. It now adjusts and explains rather than
  planning from scratch.
- The task lines in the prompt show each task's estimate.

## Re-planning never duplicates a task

Before `apply_plan` checks the items, `match_existing` runs over each new item (one with
a title and no id):

- The item's title is reduced to a base: whitespace collapsed, letter case ignored, and
  an ending like "(continued)", "cont.", "part 2", "(2)", "продовження" or
  "продолжение" removed.
- If an open task **whose own title is exactly that base** exists, the item becomes that
  task. A task already in the plan is matched first.
  - So "Polish Anemo (continued)" is the task "Polish Anemo".
  - But "Read part 2" doesn't match "Read part 1", because "Read part 1" isn't the bare
    base.
- If that task is then in the plan twice, the extra item is left out. A task has one
  place in a plan.
- The `set_day_plan` tool's answer says "already in the plan, so left out: …".
- The re-plan rules also tell the agent to move a task instead of copying it.

## The day document

- "## Plan" always holds the current timeline. A re-plan rewrites it.
- Each re-plan adds one line to "## Changes", for example: "- 12:30 · The bank is
  closed today. Dropped: Call the bank."
- Days planned before this change keep their "## Update HH:MM" sections. Both kinds sort
  between Plan and Log.

## UI

- **The "Plan your day" sheet:** a **Draft without Anemo** button next to "Plan my day"
  shows the draft in the same sheet:
  - the blocks with their times;
  - a note on tasks without an estimate and on what is left for another day;
  - "No room for N tasks";
  - "planned of free" totals.
  
  From there: **Apply** (no run), **Plan with Anemo** (the run starts from the same
  draft), or **Back** to the form. It is the same Dialog, so a bottom sheet on phones.
- **Task dialog:** "Do on" (a date) and "Estimate" (15 min to 4 h) in the details
  column.
- **Settings → Day plan:** the "Hours and blocks" card.
- The text is in English, Ukrainian and Russian.

## Screenshots

The draft in the plan sheet on phone, tablet and desktop, light and dark:
`docs/specs/36-planning/draft-*.webp`.

## Tests

- **Unit** (`tests/unit/test_day_plan_draft.py`):
  - free time;
  - the order;
  - breaks and the longest block;
  - focus hours;
  - five-minute starts;
  - what is left out;
  - the base-title matching.
- **API** (`tests/api/test_day_plan_draft.py`):
  - the draft around a meeting, with estimates, do-dates and the default 30 min;
  - picked tasks and hours;
  - a calendar that isn't busy;
  - applying, and applying again as a re-plan with a change line;
  - a "(continued)" item and a "part 3" item moved rather than copied;
  - a title that matches an open task outside the plan;
  - "Read part 2" stays a new task;
  - the task fields.
- The existing re-plan test now checks the timeline and the change log instead of an
  "Update" section.
- **Frontend:** the draft flow in `DayPlanBoxes.test.tsx`.

## Not in this part (still §5.3, for a later round)

- **Time blocks as their own objects:** several blocks per task, plain-text blocks like
  "Lunch", blocks drawn in the calendar, dragging to move or resize them, dragging a
  task onto the calendar, and "Schedule" offering free slots on phones. Today a plan
  item is one time per task.
- **"Plan my week".**
- **Roll-over** at the evening log, and the "postponed three times" question.
- **Deadlines at risk** warnings.
- The **interactive weekly review**.
