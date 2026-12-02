# Spec 45 · Claude Code commands, cache hit rates, effort and models for Code jobs

Approved by Artem on 2 Dec 2026. The approved text comes first (§1–§3, design and scope);
"As built" at the end says what was built, what was decided on the way and what was left out.

## Facts checked on the VM (2 Dec 2026, Claude Code 2.1.330)

- `claude -p "/usage" --output-format json` and `claude -p "/context" --output-format json`
  return at once with `duration_api_ms: 0`, no turns and no tokens. The text is in `.result`;
  the JSON also has `local_command`.
  - **/usage**: "Current session: 7% used · resets Dec 3, 12am (Europe/Berlin)", "Current week
    (all models)" and a line per model family, then a "What's contributing" block for 24 h and
    7 d (requests, sessions, percentage tips, top subagents, skills and plugins).
  - **/context**: the model and "Tokens: X / Y", a category table, memory files and skills.
- The VM's `~/.claude/settings.json` env has `CLAUDE_CODE_AUTO_COMPACT_WINDOW=400000`,
  `CLAUDE_CODE_SUBAGENT_MODEL=sonnet`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`, and
  `promptCacheTtl` / `subagentPromptCacheTtl` of 1 h.
- `claude --help` has `--effort <level>`. Anemo's claude-runner provider passes effort for chats
  (`backend/app/providers/adapters/claude_code.py` `runner_effort`,
  `claude-runner/runnerd/launch.py`). Code jobs (`bridge/cc.mjs` `claudeArgs`, `code_start`,
  the Code page) passed `--model` only, at start only; follow-ups and sub-agents had none.
- Token counts already stored: `code_jobs.tokens` `cache_read` and `cache_creation` per job
  (parse.py); `cached_tokens` and `cache_creation_tokens` on usage records. The hit-ratio
  formula is in `backend/app/claude_code_check.py`.

## 1. Claude Code commands from Anemo

- **Only commands that make no model call and change nothing.**
  - `/usage` and `/context` for sure.
  - Test `/cost`, `/status`, `/doctor`, `/skills`, `/agents`, `/mcp` and `/release-notes` in
    `-p`; keep those with `duration_api_ms` 0 that don't modify anything.
  - An allowlist on the server and in the bridge; never free text passed to the CLI.
- **Code page:** typing `/` in the new-job box or a job's follow-up box lists them.
  - Running one shows its output in a sheet (phone) or side panel (desktop) as Markdown,
    without starting a job.
  - The usage meter popup gets Refresh (runs `/usage`).
- **Anemo chat:** `/usage` and `/context` join the existing slash commands. They are answered
  without a model turn, run on the default Code computer, and a device picker appears when
  several computers have Claude Code.
- **`/context` for a job** runs against that job's session. First verify that `--resume <s>`
  with `/context` doesn't append to or fork the transcript. If it does, use a throwaway fork
  (`--fork-session`), or offer only the general one.
- **`/usage` is parsed:** the percentages and reset times feed the existing usage meter (so
  it's current on demand), and the "What's contributing" lines show as a short list.
- Runs through the same Anemo Desktop and bridge path as jobs: 30 s timeout, no
  `bypassPermissions`.

## 2. Cache hit rates

hit = cache_read / (uncached input + cache_read + cache_creation).

- **Per job:** in the job header beside the tokens, and in the job list. Under about 70 %: the
  warning colour and a one-line hint.
- **Code page usage popup:** 24 h and 7 d hit rate across jobs, with input, cached and written
  tokens, and the average context per request (input + cached + written ÷ requests). The
  context size was the real cost driver in round 5: about 500k per request, 640M cached reads.
- **Usage page:** a "Cache hits" stat, and the hit rate per day and per model for Anemo's own
  calls.
- **"Wasted cache" (written but never read):** only if the data supports it reliably;
  otherwise leave it out and say so.

## 3. Effort, models and sub-agent models for Code jobs

- `effort` (`low | medium | high | xhigh | max`, empty = Claude Code's default) on
  `code_start`, the New job dialog, follow-ups, and through the bridge (`--effort`).
- Model and effort on follow-ups (the reply box and `resume_session`). A change restarts the
  process, resumed.
- A sub-agent model per job (Default / Haiku / Sonnet / Opus) in the New job dialog,
  follow-ups and `code_start`. The bridge sets `CLAUDE_CODE_SUBAGENT_MODEL` plus `_FORCE=1` in
  that process's environment. Default = the computer's own settings.
- Per-computer defaults for model, effort and sub-agent model (Settings → Code, or the
  device's Code settings).
- Store them on the job (migration). Show model, sub-agent model and effort in the job header
  and list.
- `code_start`'s tool description gets one short line on when to use which level. Mind the
  tool-spec token budget.

## Design and quality

- The existing components and motion system only; phone, tablet and desktop fit with no
  sideways scroll.
- Text in en, uk and ru only (never Norwegian).
- Tests: unit; API; bridge (`cc.test.mjs`: allowlist, effort, sub-agent env); one e2e with the
  fake device.
- gen-api; screenshots in `docs/specs/45-code-commands/`.

Not in scope: model-calling commands (/compact, /clear, /init, /review…), an interactive
terminal, changing how jobs are split.

## As built

### Commands (§1)

- **The allowlist is `usage`, `context` and `mcp`**, the same in the server
  (`schemas.COMMANDS`), Anemo Desktop (`CodeJobControl.Commands`) and the bridge
  (`cc.mjs` `COMMANDS`). Checked on the VM with Claude Code 2.1.330:
  - `/cost` answers, but says the same as `/usage` for a subscription: left out.
  - `/status`, `/skills` and `/release-notes` aren't available in `-p` ("isn't available in
    this environment"); `/agents` is gone; `/doctor` waits for a key press and never
    answers: all left out.
  - `/mcp` lists the MCP servers and their state without a model call: kept.
- **`/context` of a job** runs `--resume <session> --fork-session --no-session-persistence`:
  checked that the job's transcript keeps its checksum and no fork file is written.
  `/context` without a job (the chat's) runs in the projects folder: a fresh session's
  context (system prompt, tools, memory files, skills).
- **The path:** `POST /api/code/commands` → relay action `code_command` (40 s on the
  server: the computer gives Claude Code 30 s) → Anemo Desktop runs `claude -p /<name>
  --output-format json --no-session-persistence`, stdin closed, no `bypassPermissions`.
  The bridge has the same as `node cc.mjs command --name usage [--id <job>]` (a leading
  slash is dropped; Git Bash turns "/usage" into a path otherwise, which then went to the
  model as a prompt).
- **Capabilities, not offer flags:** Anemo Desktop 1.11.0 names `code.commands` and
  `code.options` in `hello.capabilities` (`KNOWN_CAPABILITIES`), so the offer's Redis
  scripts didn't change. `CodeDeviceOut` gains `commands` and `options`.
- **`/usage` is read** (`commands.parse_usage`): "Current session" → `five_hour`,
  "Current week (all models)" → `seven_day`, "Current week (<family>)" →
  `seven_day_<family>`; the reset times through `limits.reset_from_text`. The result
  replaces the computer's usage (`usage.keep`, as of now, `job_id` null) and publishes
  `code.usage`. The "What's contributing" blocks (title and lines) go back with the text
  and show in the usage popup until the page is reloaded (they aren't stored).
- **Where commands run:** the Code page's boxes ("/" lists them; Enter or Tab picks; a
  whole "/usage" sent works too) run on the dialog's computer or the thread's (`/context`:
  that thread's session); the chat's `/usage` and `/context` (shown when some computer
  runs commands) run on the default computer: the only one that can, else the one whose
  job started last, with a picker in the panel when several can. The panel is a
  `DetentSheet` on a phone and a panel from the right edge from `md` up.
- **The usage popup** was a `role="tooltip"`; with Refresh in it, it is a `group` that
  stays open while the focus is inside (CodeJobList.test changed its query for that).

### Cache hit rates (§2)

- hit rate = cache_read ÷ (input + cache_read + cache_creation), from each job's last
  result (`code_jobs.tokens`). Under 70 % (with at least 20k input tokens, so a tiny job
  doesn't warn) it is in the warning colour, and the thread header adds one line: a new
  session, a changed model or effort, or a pause longer than the cache keeps sends the
  whole context again.
- **Per job:** the result card (that job) and the header (the thread's jobs together);
  the list shows "92 % cached" per thread.
- **`GET /api/code/cache`:** the jobs whose last activity falls in the last 24 h / 7 d.
  Results now keep `requests` (`usage.iterations`, else `num_turns`), so the average
  context per request is (input + cached + written) ÷ requests over the jobs that say
  their requests; older jobs count for the hit rate but not for the average.
- **Usage page:** totals and groups gain `cached_tokens`, `cache_creation_tokens` and
  `cache_input_tokens` (the input of the calls whose provider reports cache reads, so a
  provider without caching doesn't count as misses). A "Cache hits" stat, "Cache hits" in
  the per-day chart's metric list, and "N % cached" under each group's input tokens (a
  line in the cell rather than another column, so the table doesn't get wider on a phone).
- **"Wasted cache" is left out.** A job's cache writes can be read by its own later
  requests, by a follow-up, by sub-agents, or by nothing once the cache's TTL (5 minutes to
  1 hour) passes; Claude Code's per-result counts don't say which, so any "written but
  never read" number would be a guess.

### Effort and models (§3)

- `effort` (low | medium | high | xhigh | max) and `subagent_model` (haiku | sonnet | opus)
  on `POST /api/code/jobs`, `…/follow-up`, `…/messages` and the `code_start` tool;
  migration 0099 stores them on `code_jobs` (and a message's new options on
  `code_messages.options`). On a request, a field left out takes the thread's last job's
  (for a follow-up) and then the computer's default; `""` means Claude Code's own default
  over the computer's.
- **Per-computer defaults** are in the `code` settings section (`defaults`, by device id),
  edited in Settings → Devices (the Claude Code card). The New job dialog starts from them;
  "Default" is sent as `""` only when it overrides a default, so a start without defaults
  looks as before.
- **Follow-ups:** the box's options button shows Model, Effort and Sub-agents, each "as
  before" until changed. A change while the job runs sends the message with the options:
  the server stops the job (`code_cancel`) and resumes its session with them and the
  message as the prompt (a message with options is never handed to the running process).
- **The bridge and Anemo Desktop** (1.11.0) take `effort` (`--effort`, after the other
  options) and `subagent_model` (`CLAUDE_CODE_SUBAGENT_MODEL` and `_FORCE=1` in that
  process's environment only). An older Anemo Desktop gets neither: asked for explicitly,
  the server answers `options_unsupported`; from the defaults, they are left out.
- **Shown:** the header has Model (short: "Opus 5.5"), Effort and Sub-agents; the list
  line has the model and "Effort: … · Sub-agents: …". A job started on the computer
  (cc.ps1, the terminal) shows no effort or sub-agent model: the `code.job` message
  doesn't carry them, and Anemo only knows what it started a job with.
- `code_start`'s tool description gained one short field hint ("low: quick edits; xhigh:
  hard bugs"); the tool specs stay within their budget (92 800 characters).

### Not done

- `/compact`, `/clear`, `/init`, `/review` and any other command that calls the model or
  changes something (out of scope); no interactive terminal.
- The "What's contributing" lines aren't stored: after a reload they come back with the
  next Refresh.

### Screenshots

In [45-code-commands/](45-code-commands/), each at `desktop` (1440×900, light), `tablet`
(900×1180, dark) and `phone` (390×844, light), taken against a fake Anemo Desktop 1.11.0.
None of them scrolls sideways (checked on the page, the dialogs and the panel).

- `job-*`: a job's header (model, effort, sub-agents, cache hits) and the list line.
- `job-low-cache-*`: 12 % in the warning colour, with the hint.
- `usage-popup-*`, `usage-popup-cache-*`: after Refresh. The windows, "What adds to it",
  and the prompt cache for 24 h and 7 d.
- `slash-menu-*`, `context-panel-*`: "/" in a job's box, then the job's `/context`.
- `follow-up-options-*`: the follow-up box's Model, Effort and Sub-agents.
- `new-job-*`: the New job dialog with an effort and a sub-agent model.
- `device-defaults-*`: Settings → Devices, the computer's defaults.
- `usage-page-*`: the Cache hits stat and "N % cached" per model.
