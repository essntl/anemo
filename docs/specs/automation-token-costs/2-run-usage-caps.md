# Automation token costs, item 2: tokens and cost per run, with a cap

Branch `tokens/2-run-usage-caps`. What each automation run used, shown per run and per
sub-agent, the 7- and 30-day totals, and an optional cap per automation.

## What is recorded

Every model request of a run was already recorded as a usage record (`usage_records`:
input, output, cached and written tokens, and the cost from the provider or the model's
price table), and was added up in `run.totals`. Two gaps:

- **Sub-agents' tokens were not added to their parent.** Their cost was
  (`subagents.charge_parent`), but not their tokens. Now the parent's totals have
  `child_input_tokens`, `child_output_tokens`, `child_cache_read_tokens`,
  `child_cache_creation_tokens` and `child_api_equivalent_cost_usd`, added up across
  levels. The run's own counters stay its own.
- **Usage records of automation runs didn't name the automation.** Now they do, sub-agents'
  records too (`AgentRun.automation_id_for_usage`). A record outlives its run: retention
  deletes a run's chat and, with it, the run.

## Where it is shown

- **Run log** (`GET /api/automations/{id}/runs`): every run has `usage` (its sub-agents
  included) and `subagents`, one entry per sub-agent at any depth with its task (trimmed
  to 200 characters), status and usage. On the Automations page each run says
  "41k tokens · 36k cached · $0.03". The details (input, output, cache read and written)
  are on hover, and "N sub-agents" opens the list.
- **Totals**: `GET /api/automations/usage?days=7` (1 to 90) adds up the usage records of
  each automation's runs and sub-agents, grouped in one query. Runs are counted by their
  chats. Above the run log you can switch between "Last 7 days" and "Last 30 days". Older
  records from before this change count only through their run, while it still exists.
- **list_schedules**: each automation's settings show its caps, and a line "Last run
  used: 41,200 tokens (36,000 cached), $0.0310".
- Cost: where the provider reports it (OpenRouter) or the model has a price. A Claude
  subscription has no per-token price; there the run says what it would have cost on the
  API, if Claude Code reported that.

## The caps

`max_tokens` and `max_cost_usd` on an automation (API, the dialog's run settings,
`create_schedule` / `update_schedule` as `max_tokens` and `max_cost`). None (the default)
means no cap. The bounds are 10,000 to 100,000,000 tokens, and more than $0 up to $1,000.

- **What counts**: input tokens (cached ones included) plus output tokens, the run's and
  its sub-agents'. Cached tokens count because the user asked for a cap on tokens; a cap
  on money is `max_cost_usd`, where cached tokens are cheap. The cost counts only calls
  with a known price.
- **How it stops**: like the other limits (`Limits.max_tokens` next to `max_cost_usd`).
  The loop checks before each model request; a run that has reached a cap stops. Since
  the automation has a limit of its own, the run **fails** with "Stopped: the run reached
  this automation's token cap (10,000 tokens, sub-agents included)." There is no wrap-up
  request after a cost or token cap, because it would spend more. One request can go past
  the cap: it is checked between requests.
- **Sub-agents** get at most what is left of the cap (`subagents.remaining_budget`), as
  they already did for steps, tool calls, time and cost. A sub-agent that reaches its
  share ends with a note. Its usage is then charged to the parent, which reaches the cap
  and fails.
- The agent's own cost limit (Settings > Permissions) still applies; the lower one wins.
- Scripts (automations of kind "script") don't use the caps; they call no model by
  themselves.
