# Automation token costs, item 3: a `model` for run_subagent

Branch `tokens/3-subagent-model`. An agent can run a sub-agent on a cheaper model, for
example one that only reads pages and sums them up.

- `run_subagent` takes an optional `model`: a model's display name, its key, "name ·
  provider" (the form the refusal lists) or its id, case-insensitive.
- **Default unchanged**: without `model`, the sub-agent asks for what its parent asked for
  (`parent.requested_model_id`). When that is nothing, it gets its profile's default model,
  then the agent default from Settings, exactly as before.
- **Only models set up in Settings**: the model must be on, its provider must be on, and it
  must be able to use tools (an agent needs them). A name that doesn't match is refused
  before anything starts, with the list of names that would work (up to 30):
  "There is no model 'gpt-9' a sub-agent can use. Models: Small reader · Cheap; …". A
  name two models share ("Twin · Anthropic", "Twin · OpenRouter") is refused too, and must
  say which.
- **Rules unchanged**: the call is still the `agent.spawn` capability, checked by the
  policy engine like any other call. The approval now says the model too ("Start a
  sub-agent (Small reader): skim"). The sub-agent's profile still sets its instructions,
  permissions and limits, and it still gets at most the budget its parent has left
  (item 2's token cap included). An explicit model takes precedence over the profile's
  default model only.
- Code: `subagents.find_model` (next to `find_profile`), `spawn(model_name=…)`, and the
  field on `SubagentInput`. Tests are in `tests/api/test_subagents.py`.
