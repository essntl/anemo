# Spec 42 · Automation recipes (round 5, §5.8)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026.

## What

The Automations page gets a **Recipes** section: ready-made automations in plain words. Each
card says:
- what the automation does;
- when it runs;
- the tools it may use (its tool list, so a run can't do more);
- about how many tokens a run takes, with the cost at a small and at a large model's price
  ($0.80 and $15 per million tokens; an estimate, said as one).

**Set up** opens the usual dialog filled in: the name, the prompt, the schedule, the tool
list and any change check. Nothing runs until it is saved. A recipe already set up (an
automation of that name) leaves the list. The New button's menu still lists them too.

## The recipes

| Recipe | When | Tools |
|---|---|---|
| Daily summary | daily 18:00 | get_focus_stats, list_tasks |
| Weekly review reminder | Sundays 18:00 | list_tasks, list_events, send_notification |
| Stale-task sweep | Mondays 09:00 | list_tasks, update_tasks (one batch to approve) |
| Sort my captures | daily 20:00 | list_tasks, update_tasks |
| Birthdays | once, when run | read_document, list_tasks, create_task |
| Summary when a Code job ends | the "Claude Code job ended" trigger, added after saving | code_status, send_notification |
| Watch a web page | hourly, only when the page changed (a change check on read_web_page) | read_web_page, send_notification |
| Daily journal prompt | daily 21:00 | list_tasks, get_focus_stats, send_notification |
| Monthly bills | once, when run (edit the list in the prompt first) | list_tasks, create_task |

## Differences from the brief

- **Birthdays** is a one-off agent run, not a script. It turns `documents/birthdays.md` into
  yearly repeating tasks, so after that no model runs at all. A script recipe needs code
  approval, and People (§5.7, not built) would be the better source.
- **The Code job summary** needs its trigger added after saving; the dialog can't add
  triggers to an automation that doesn't exist yet. The card says so.

## Tests

- `templates.test.ts`: every recipe has a description, a "when", real tools and a token
  estimate; the schedules are what they say; the change check's arguments are JSON.
- `AutomationsPage.test.tsx`: the recipes show when they run, their tools and the estimate,
  and Set up opens the filled dialog.
