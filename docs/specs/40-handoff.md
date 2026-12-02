# Spec 40 · Hand a task to Anemo (round 5, §5.6, first part)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026. What was built, and what is
left.

## What

Every open task has **Hand to Anemo**. It starts a background run with the task as its
brief, and the task shows how it goes. When the run ends, the task waits for your review
and you are told.

## How

- **The run** (`features/handoff/service.py`):
  - It is an automation run of one built-in automation, `dp.handoff`. Like the Day plan's,
    it is never scheduled and not editable.
  - It is logged with its cost under Automations, uses the default profile's tools, and
    asks like any background run (`on_ask = "pause"`). An approval or a question it needs
    waits in Needs you and on the task.
  - Its chat is called "<task> · Anemo" and belongs to the task's project, so the project's
    instructions apply.
- **The brief** has:
  - the title, task id, due day and project;
  - the notes;
  - the checklist;
  - the attached files;
  - the linked items;
  - the rules: work as far as you can, ask with `ask_user` for what only you can do, don't
    mark the task done, and end with two to four lines on what was done and what is left.
- **The task while it runs:**
  - It goes *in progress*.
  - `GET /api/tasks/{id}/handoff` returns the latest run: its status, its chat, whether it
    waits for you, the outcome line and the times.
  - The task dialog shows it, refreshed by the event stream (`run.status`,
    `approval.requested`) with no polling: "Anemo is working on it", "Anemo is waiting for
    you" (with *Answer in the chat*), "Anemo finished: review it" (with the outcome line), or
    "Anemo stopped".
- **When the run ends** (`on_run_finished`, called from `agent_finalize`):
  - The chat and the documents and events the run made or changed (from `run.changes`) are
    linked to the task.
  - The task goes *waiting*: for your review.
  - A notification says "Anemo finished: <task>", or "Anemo stopped", with the outcome or
    the error.
- **Refusals:** `POST /api/tasks/{id}/handoff` returns 409 `handoff_running` while a run
  works on the task, 409 `task_finished` for a finished task, and 404 for a missing one.

## Not in this part (still §5.6)

- **Presence:** one consistent "working / waiting for you / blocked / done" state for every
  kind of run, with the current step, in the Rail, the tab bar and the Island. Today the
  Runs badge and the Island's approval alerts cover part of it.
- **Hand-over, "Your turn":** a card that opens the browser panel or the device when the
  agent needs a login, a CAPTCHA or 2FA, and "Done, continue" to resume with a fresh look.
  The agent can already ask with `ask_user`, and the brief tells it to.
- Attaching files the run made to the task. Documents and events are linked; files aren't
  yet.

## Tests

- `tests/api/test_handoff.py`: a handed task runs with its brief, refuses a second run,
  comes back waiting with its chat linked and a notification; a finished or missing task
  can't be handed.
- `HandoffPanel.test.tsx`: the button, and each state.
