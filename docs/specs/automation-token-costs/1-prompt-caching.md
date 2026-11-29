# Automation token costs, item 1: prompt caching for automation runs

Round: a user reported that automations (scheduled prompts and their agent runs) use too
many tokens. Each item of the round has its own PR and its own notes file in this folder.
This one covers whether provider prompt caching applies to automation runs and their
sub-agents. It was checked in the code on 29 Nov 2026, and the fixes are in
`tokens/1-prompt-caching`.

## How an automation run builds its request

`automations.service.start_run` creates a conversation with one user message, the
automation's prompt. `runtime/agent_snapshot.snapshot_run` then freezes the request's
parts. In the order a provider reads them:

| part | what is in it | changes between runs? |
| --- | --- | --- |
| tools | the run's tools, **sorted by name** (`AgentRun._specs`), shared field text said once (`say_once`). Without a tool allowlist this is the whole toolset, about 100 tools, **~27k tokens** | only when the set changes (an MCP server, the browser container, a computer coming online) |
| system | the agent prompt, the profile's instructions, the skills index (ordered by name), the memory-tools hint, the project, the browser hint, the "Scheduled run" section (the automation's name, its notify and on_ask rules), then the always-included memories (pinned ones and instructions, snapshotted once per conversation). **~1.3k tokens** plus profile, skills and memories | no date or time, no ids. Only a pinned memory edited between runs changes it, and only at the end |
| first message | the automation's prompt | no |
| turn context | at the end of that message: date and time, memories that fit the prompt, the state note, approvals still waiting, the change check's findings, the event that started the run, online computers | yes, every run |
| later messages | each step's answer, tool calls and results | per run |

So the parts were already in a cache-friendly order (that was the work of earlier rounds:
`runtime/turn_context.py`, `memory_context.py`). Nothing early in the prompt changes from
run to run. The new test `tests/api/test_automation_prompt_cache.py` now holds that: two
runs, and two sub-agents of one run, send the same tools and system prompt byte for byte,
and the state note and date appear only in the turn context.

Sub-agents get their own system prompt (plus the sub-agent section) and their task's tool
list. Sub-agents with the same tool list share a prefix. Sub-agents with different lists
don't, which is expected.

## Per provider: before and after

The estimates are for an automation with the full toolset (prompt start ≈ 29k tokens),
4 model requests per run, hourly. They are in "full-price input token equivalents" for
the prompt start only (the growing tail is the same before and after). A cache write
costs 1.25× (5-minute lifetime) or 2× (1 hour), and a read 0.1× (0.05× on Opus 5.5 and
Sonnet 5.5).

| provider | before | after |
| --- | --- | --- |
| **Anthropic API** | Cached within a run: markers on the last tool, the system prompt and the last block. But entries live 5 minutes, so every hourly run wrote the whole start again: 1.25 + 3 × 0.1 = **~45k** per run | Automations whose runs are 5 to 60 minutes apart mark tools and system with `ttl: "1h"`, and their sub-agents inherit it. The next run reads the start: 4 × 0.1 = **~12k** per run (the first run of a day pays 2×) |
| **OpenRouter, Claude models** | **Not cached at all.** OpenRouter caches Claude only with `cache_control` markers, and none were sent: 4 × 1 = **~116k** per run | A marker on the system prompt (it covers the tools before it), the same 1-hour rule, and top-level automatic caching for the conversation's end: **~45k** within the hour's first run, **~12k** for hourly runs |
| **OpenRouter, other models** (OpenAI, Gemini 2.5+, DeepSeek, Grok, Moonshot) | Cached by the provider by itself (prefix ≥ 1024 tokens for OpenAI) | Unchanged |
| **OpenAI** | Cached by itself; requests may land on different cache machines | `prompt_cache_key` (a hash of the system prompt and tool names) keeps requests with the same start together. Fewer misses, but the count can't be estimated from here |
| **Google (Gemini, OpenAI-compatible endpoint)** | Implicit caching on 2.5+ models | Unchanged |
| **Local servers** (Ollama, vLLM, llama.cpp…) | Their own prefix cache, if any | Unchanged (no new parameters are sent to them) |
| **Claude Code (subscription)** | A new session per automation run and per sub-agent (`session_key_for`). The runner sets `CLAUDE_CODE_PROMPT_CACHE_TTL=1h`, the system prompt is Anemo's (a file, the same bytes every run), and tools are Anemo's MCP bridge tools sorted by name. So hourly runs already read the start | Unchanged. Daily automations pay the 1-hour write premium there; that is the runner's setting, not changed in this round |

Also fixed: OpenRouter reports cache writes (`prompt_tokens_details.cache_write_tokens`).
They are now recorded as `cache_creation_tokens`, as on Anthropic.

## Not changed, worth knowing

- **The full toolset is most of the prompt.** An automation without a tool allowlist sends
  ~27k tokens of tool specs on every request, cached or not. The allowlist
  (`tool_allowlist`, "Tools" in the automation's settings) is the biggest lever after
  caching.
- **Cached tokens still count as input tokens** in `run.totals.input_tokens` (Anthropic's
  adapter adds reads and writes to the input count). A run that looks like 120k input
  tokens may cost what 20k uncached tokens do. Item 2 shows cached tokens separately.
- Changing the run's tools between runs (an MCP server added, the browser container
  stopped) or a pinned memory edited misses the cache once. That is expected.
- The wrap-up after a limit and messages from the user during a run are added at the end
  of the transcript, so they don't break the cached part.
