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

(Filled in below as the work lands.)
