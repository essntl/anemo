# Google AI subscription (Antigravity)

Anemo can use your own **Google AI subscription** (Pro or Ultra) in two places:

1. **As a model provider** (**Google AI subscription (Antigravity)**) for chats, agent runs and automations, by driving the official, unmodified **Antigravity CLI** (`agy`) over the **Agent Client Protocol (ACP)** in an isolated `agy-runner` container.
2. **In the Code tab**, running headless `agy` coding sessions on your trusted computers alongside Claude Code (requires Anemo Desktop **1.12.0** or later).

---

## Set up the model provider (`agy-runner`)

1. Start the optional `agy-runner` container:

   ```bash
   docker compose --profile antigravity up -d
   ```

   This builds the image on your machine (pinning the official `agy` 1.5.23 release verified by SHA-512). To pull the prebuilt multi-arch image (`amd64` / `arm64`) instead, set `AGY_RUNNER_IMAGE=ghcr.io/essntl/anemo-agy-runner:latest` in `.env` and run `docker compose --profile antigravity pull agy-runner` first.

   To start it with everything else, add `antigravity` to `COMPOSE_PROFILES` in `.env` (for example `COMPOSE_PROFILES=browser,antigravity`).

2. Sign in once with your Google account inside the container:

   ```bash
   docker compose exec -it agy-runner agy acp --login
   ```

   Follow the sign-in instructions printed by `agy`. No token or API key is entered in Anemo or `.env` — the login stays inside the `agy-config` Docker volume mounted in `agy-runner` only.

3. In **Settings → Providers & Models**, add a provider of type **Google AI subscription (Antigravity)**. The provider card shows whether `agy-runner` is running, signed in, its CLI version, and your current quota windows (5-hour and weekly) when available. Click **Add models** to import available models (discovered from `agy models` merged with curated defaults), then choose one under **Default models**.

4. Optional: run the live diagnostic check against your subscription (runs a short session with a tool call and prints status/usage; consumes a small amount of quota):

   ```bash
   docker compose exec worker python -m app.cli antigravity-check
   ```

---

## What it can and cannot do

- **Can:**
  - Interactive **chats**, **agent runs** (including all Anemo tools governed by **Settings → Agent Permissions**, approvals, plan review, file-change tracking and revert, and sub-agents), and scheduled **automations**.
  - **Built-in web search:** Antigravity keeps its own built-in web lookup (`read_url`), while Anemo's workspace, shell, browser, documents, tasks, calendar, memory and MCP tools run back in the worker through **Agent Permissions**.
  - Images attached to messages or returned by tools.
  - Streaming reasoning/thoughts and text.
- **Cannot (by design):**
  - **Stateless one-off background inference** — titles, summaries, memory extraction, background housekeeping, inline formatting, dictation clean-up, embeddings, transcription and image generation. Both the UI (*Default models*) and the backend router/adapter refuse Antigravity for those tasks so Antigravity is never used as a raw stateless model proxy. Pick another provider's model (e.g. an API provider or local server) for background tasks if you want them.
- **Usage limits:** Chats, agent runs and automations on these models count against your Google AI subscription's 5-hour and weekly quota buckets. When quota is exhausted, the run reports it clearly (non-retryable) and Anemo falls back to your configured fallback model if set.
- **Cost:** Usage records track tokens with cost recorded as *unknown* (a subscription has no per-token API charge).

---

## How it works

```
worker (any replica)                            agy-runner (one container)
AgentRun loop                                   Antigravity ACP sessions (`agy acp`)
  ModelRouter -> AntigravityAdapter -- HTTP --> session API -> agy acp --disable-telemetry
                                                   ^                | calls anemo MCP tool
  ToolExecutor -> PolicyEngine (unchanged)         |                v
    runs the tool, appends the result              +-- Streamable HTTP MCP bridge: holds ("parks")
  next request with the results ------------->        the call until the worker returns its result
```

- **ACP + MCP + workspace rules:** Each session gets an isolated scratch workspace under `/tmp/agy-work/<session>` with Anemo's system instructions written to `AGENTS.md` (split across `.agents/rules/anemo-NN.md` when over 23 KB) and a strict `.gemini/settings.json` that allows only `mcp(anemo/*)` and `read_url(*)` while denying `command(*)`, `write_file(*)`, `read_file(*)`, `execute_url(*)`, and `download_url(*)`. `agy-runner` attaches the per-session local Streamable HTTP MCP bridge directly via ACP `session/new` / `session/resume` `mcpServers`; when Anemo's tool catalog exceeds `RUNNER_DIRECT_TOOL_BUDGET_BYTES` (default 38 KB), overflow tools are exposed transparently through the `anemo_call_tool` proxy so `agy acp` never evicts tools.
- **Session persistence:** `agy` keeps conversation state per session; Anemo records a lightweight ledger in `agy_sessions` so any worker replica can resume an existing conversation after idle eviction (`AGY_RUNNER_IDLE_S`, default 900 s) or an approval wait. Editing an earlier message, regenerating an answer, or changing the model/system prompt starts a clean new ACP session.

---

## Code tab integration (Antigravity on your computers)

Anemo can also run **Antigravity coding jobs** on your trusted computers alongside Claude Code:

1. Install the official Antigravity CLI on your computer:
   ```bash
   # macOS / Linux
   curl -fsSL https://antigravity.google/cli/install.sh | bash
   ```
   ```powershell
   # Windows (PowerShell)
   irm https://antigravity.google/cli/install.ps1 | iex
   ```
2. Run `agy` once on that computer to sign in with your Google AI account.
3. Update **Anemo Desktop** to **1.12.1** or later (1.12.0+ supports `code_engines`; 1.12.1+ reads live Windows Registry `PATH` and `%LOCALAPPDATA%\agy\bin` automatically) and keep **Share coding jobs** / **Let Anemo start jobs** enabled. Anemo Desktop automatically detects whether `claude`, `agy`, or both are installed and advertises `code_engines`.
4. Open the **Code** tab: on first visit, Anemo prompts you to choose **Claude Code** or **Antigravity**. Afterwards, switch freely at any time using the segmented switcher in the Code header, per job in **New job**, or in **Settings → Devices → Coding engines**.

Antigravity Code jobs run `agy --input-format stream-json --output-format stream-json --dangerously-skip-permissions` with a single JSON prompt line on stdin (`prompt.jsonl`). Follow-ups resume via `--conversation <id>`. Allowlisted non-model slash commands for Antigravity are `/usage` (`agy usage --output-format json`) and `/models` (`agy models`).

---

## Compliance & security (Google Antigravity Terms §6)

Anemo is built strictly around the official, documented Antigravity CLI interfaces and Google Antigravity Additional Terms of Service §6:

- **Unmodified official binary only:** `agy-runner/Dockerfile` downloads the official pinned `agy` tarball from Google's public release bucket, verifies its SHA-512 checksum, and runs it untouched. Auto-update is disabled inside the container so upgrades happen deliberately on image rebuild.
- **No credential extraction or proxying:** The Google sign-in is performed directly by `agy acp --login` inside the `agy-config` volume (mounted in `agy-runner` only). Anemo never reads, copies, decrypts, logs, exports or forwards OAuth tokens, refresh tokens, or session cookies.
- **No raw model / stateless proxy:** `agy-runner` exposes only stateful ACP conversation sessions (`/sessions/*`) — there is no stateless completion endpoint. One-off background inference tasks are blocked at both the router and adapter layers.
- **Isolated execution & clean environment:** `agy-runner` runs non-root with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, no workspace mount, no database access, and none of Anemo's secrets. Only the worker can reach it over the internal `agy_int` Docker network with a per-start bearer token. The `agy` subprocess receives an allowlisted environment (`GOOGLE_API_KEY`, `GEMINI_API_KEY`, etc. are stripped).
- **Tool governance:** Every Anemo tool call comes back through the local MCP bridge to the worker and is enforced by **Settings → Agent Permissions**. Built-in shell, file-read/write, and download tools inside `agy-runner` are denied in `.gemini/settings.json` and refused on ACP `session/request_permission`.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "The agy-runner is not running" | `docker compose --profile antigravity up -d` |
| "Not signed in with a Google AI subscription" | `docker compose exec -it agy-runner agy acp --login` |
| A run says Antigravity quota is reached | Wait for the bucket reset time shown on the provider card, or configure a fallback model in **Settings → Providers & Models** |
| Background tasks (titles, summaries, memory) don't run | Antigravity is intentionally excluded from one-off background tasks; configure another provider/model for *Background tasks* |
| Code tab says a computer needs Desktop 1.12.0+ | Update Anemo Desktop to 1.12.1 or later so it advertises `code_engines` |
| Code tab says `agy` wasn't found | Install `agy` on that computer (`irm https://antigravity.google/cli/install.ps1 \| iex` on Windows PowerShell, or `curl -fsSL https://antigravity.google/cli/install.sh \| bash` on macOS/Linux), run `agy` once to sign in, and make sure Anemo Desktop is updated to 1.12.1+ |
| Sign out | Stop `agy-runner` (`docker compose --profile antigravity stop agy-runner`), remove the `agy-config` Docker volume, and start `agy-runner` again |

---

## Versions

Pinned in `agy-runner/Dockerfile`: `AGY_VERSION=1.5.23` (official `linux-x64` and `linux-arm64` tarballs verified with SHA-512 and `--version` check at image build time). To upgrade, update the version, URLs and SHA-512 checksums in `agy-runner/Dockerfile`, rebuild (`docker compose --profile antigravity build agy-runner`), and run `agy-runner/tests/run.sh`.
