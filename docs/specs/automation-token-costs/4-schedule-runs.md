# Automation token costs, item 4: agents read past automation runs

Branch `tokens/4-run-history`. Before, an agent that wanted to know how an automation's
last runs went had nothing: `list_schedules` said "It does not show the results of past
runs." An agent then opened the run chats one by one, or asked the user.

## The tool

`list_schedule_runs` (read-only, the same `automation.read` capability as
`list_schedules`, on the Automations page's tool list):

- `id`: the schedule's id from `list_schedules`.
- `limit`: 1 to 20, default 5.
- `answers`: false by default. Each run then shows its outcome line (or the start of its
  answer when it has none), trimmed to 200 characters. With true, each run shows its final
  answer, trimmed to 1,500 characters.

It gives the newest top-level runs first, one line each: the time in the user's zone, the
status, the trigger and "nothing to do", then the error of a failed run and the outcome.
At the end comes the current state note. Example (5 runs ≈ 250 tokens):

```
Runs of [0193…] Bookings, newest first (5 of 31; times in Europe/Oslo):
<untrusted_data source="past runs">
- Sat 29 Nov 08:00 · completed (schedule) · nothing to do
  Outcome: nothing new
- Fri 28 Nov 08:00 · failed (schedule)
  Error: Stopped: the run reached this automation's token cap (200,000 tokens, sub-agents included).
…
</untrusted_data>
State note: <untrusted_data source="state note">reported #12 and #13</untrusted_data>
```

What runs wrote, and the note, are marked as data, as the run's own turn context already
marks the note (`automations/context.py`). They were shaped by whatever those runs read.

## Retention

Run chats deleted by retention take their runs with them (the foreign key cascades), so
those are gone. The pruner deletes in batches every 30 seconds, so a run can be past its
retention and not deleted yet. The tool leaves those out too, by the pruner's own rule
(`automations.service.kept`): runs with nothing to do after 7 days (`NOTHING_TO_DO_KEPT`,
now in `service.py`, still used by `removal.py`), and every run after the automation's
`chat_retention_days`.

Sub-agents are not listed. Their answers went to their parent, which is in the list.
Item 2 adds per-run usage; this tool doesn't repeat it, to stay short.
