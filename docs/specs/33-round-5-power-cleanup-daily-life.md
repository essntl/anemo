# Spec: Round 5 · power, cleanup and the leap past Claude Duet and Grok Bot

Approved by Artem on 30 Nov 2026 ("make a big plan and build it"; "think real hard about what features can be added… it's supposed to be like a second brain, planning, automation and work optimisation all in one"). One Opus Claude Code job builds it phase by phase. This document is the plan **and** the job's brief: the job gets it word for word.

(Numbered 33: number 32 is taken by the ChatGPT plan provider spec, which waits for Artem's OK.)

**Why.** With frosted glass and an animated background, Artem's laptop GPU sits at about 75 % and the battery drains. The laptop is a Xiaomi Book Pro 14 (Intel Arc B390 integrated GPU, 3120×2080 at 120 Hz) running Anemo in Chromium-based browsers (a Chrome app window, Helium). The cause is in the code: every `.glass` panel has `backdrop-filter: blur(18px) saturate(1.3)`. Under it, `.app-gradient` is about 3.2× the window (`inset: -40%`), rotates and scales every frame, and sits inside a wrapper with `filter: blur(var(--bg-blur))`. Moving content under a backdrop blur makes Chrome redo every blur on every frame: two or more full-screen blurs, 120 times a second.

Beyond that fix, Anemo has to become the one place a person runs their day from: a second brain, a planner, an automation engine and a work optimiser in one. It must be clearly better than Claude Duet and Grok Bot, and its code must be clean enough that anyone can keep working on it.

---

## The scorecard: how we know it got better

"Better" is measured, not claimed. Report these numbers in the PRs and in the final message:

| What | Target |
|---|---|
| GPU with Aurora + tinted glass, laptop on battery | under 10 % (now about 75 %). Artem's assistant measures on the laptop after the deploy. |
| Capture: shortcut → saved task | under 2 s, no model call |
| Share from another phone app into Anemo | 3 taps or fewer |
| "Plan my day" draft | under 300 ms, no model call. Tokens per Day plan run down by half. |
| A change in an external calendar shows in Anemo | within 15 min |
| Needs you and notifications | no model calls. Apart from urgent ones, pushes are batched into digests. |
| Opening the app (warm, with the opt-in offline copy) | usable in under 1 s |
| Tool specs per request (phase 4) | measured before and after |
| Code health (phase 3) | no non-generated source file over 600 lines outside a shrinking allowlist, zero import cycles, dead code removed |

---

## How the job works (rules)

**Model and sub-agents.** You (the Opus session) do all design and all code changes, item after item, in this one session. Sub-agents (the Task tool) may run **only on haiku or sonnet**, and only for:
- reading, searching and summarising code (e.g. the audit areas in phase 2)
- reading long test or CI logs
- small mechanical work (e.g. uk/ru translations of new strings)

Never use them to design or write features or refactors.

**Git.**
1. First `git checkout main && git pull --ff-only`. The VM's local main is about 88 commits behind.
2. Work in worktrees under `.worktrees/`, one PR per phase (or per area or feature inside a big phase).
3. Phase 1 branches off `origin/main` and opens its PR first, so Artem can merge it while you go on.
4. At the start of every later phase and feature, `git fetch`:
   - If the earlier PRs are merged, branch from `origin/main`.
   - If not, stack on the previous branch, point the PR at it, and say so at the top of the PR. Rebase the stack when main moves. Every PR must stay free of conflicts.
5. Check `gh pr list` each time. Another job's PR may be open (the tab-transition PR from 30 Nov). Don't touch its files until it's merged.
6. Never merge, never enable auto-merge, never push to main.

**Quality bar (every PR).**
- Before you open or update a PR, `sh .local-env/ci-remote.sh --src <worktree> changed` (Git Bash) must be green. Check the "N passed" line.
- The gotchas in `docs/code-map.md` apply:
  - migration numbers against `origin/main`
  - `make gen-api` after API changes
  - uk + ru for every new UI text
  - a version bump when `desktop/` or `android/` changes
  - import boundaries (fix the dependency, never add an exception)
- Every UI change works on phone, tablet and desktop (spec 28 navigation, spec 30 continuity). Follow Artem's UX rules: one cohesive workspace, return to where you were, one motion system, nothing scrolls sideways on phones.
- Refactors that keep behaviour the same never share a commit with behaviour changes.
- Write PR descriptions in plain English: what, why, how it was tested, measured numbers. For UI changes, add screenshots on phone, tablet and desktop, light and dark. Artem is learning to code: the why matters.
- Add this spec to `docs/specs/`, following that folder's naming. Each feature in phase 5 first gets its own short spec there: what, why, the UI on each platform, data, tests. Artem approved phase 5 on 30 Nov, so build each one right after writing its spec.

**State for resuming.** Keep `C:\dev\round-5-progress.md` (outside the repo) up to date after each item: done, PR number, branch, what's next, open questions. If the usage limit stops you, you'll be resumed in this same session. Re-read that file first.

**Final message.** End with:
- the PRs in merge order, one line each
- the scorecard numbers
- the audit highlights
- what wasn't done and why
- the decisions Artem has to make

---

## Phase 1 · Power, GPU first (PR off main, first)

### 1.1 Glass without blur becomes the default
- Add a setting `glass_blur: bool = False` to `AppearanceSettings` (backend `features/settings/sections.py`). `glass` and `glass_strength` stay.
- **Glass on, blur off (the new default):** panels get a tinted, see-through fill and **no `backdrop-filter` anywhere**. That includes `.glass-sticky`, the view-transition pictures of the chat panel, and the inline preview in `MoreCards.tsx`.
  - Without blur the panels must be more opaque to stay readable: Strength maps to about 96–82 % opaque in light mode, a little less in dark. Tune it with screenshots over Aurora, Dusk, Lagoon and a busy photo at the default dim.
  - Sticky headers inside glass get a fill that matches the panel, so no band shows.
- **Glass on, blur on:** today's frosted look, but only when the power mode allows it (1.2). Otherwise it falls back to tinted.
- Settings > Appearance > Frosted glass gets a "Blur (uses more power)" switch with a one-line hint. The live preview follows it.
- Existing users with glass on, Artem included, get tinted panels after this. That's intended: power comes first. Say so in the PR. Artem will raise the background dim himself.

### 1.2 Power mode
- Add `power_mode: Literal["auto", "saver", "full"] = "auto"` (Settings > Appearance, "Power use" row, with a short explanation).
- It's worked out **per device in the browser**:
  - **Auto** = Saver on battery, Full when plugged in.
  - Battery state comes from `navigator.getBattery()` (Chromium) and its charging events.
  - Where that API is missing: Full on desktop-class pointers, Saver on coarse pointers (phones, tablets).
- **Saver turns off:**
  - backdrop blur
  - the animated background (one still frame instead)
  - playback of animated pictures and videos (their still frame)
  - decorative endless animations
- In Saver, background polling also slows down (1.6). Functional "working" indicators stay, in their cheapest form (1.5).
- Expose it as `html[data-power='saver'|'full']`, like `data-glass`, plus a small hook (`usePowerMode()`) for TypeScript.

### 1.3 A new renderer for the animated gradient
Replace the CSS layer (`.app-gradient` in `styles/appearance.css`, `AppBackground.tsx`, `gradients.ts`) with a **small canvas**:
- Longest side about 160 px, with the window's proportions.
- Drawn with the same colours, spot positions and motion as today (built-ins, custom drift and linear bands, the speed setting).
- Stretched to the window by CSS. The smooth upscaling makes it soft for free.

How it runs:
- Redraw at most about 15 fps from a timer, not every animation frame, and only while animating. If "fast" visibly steps, allow up to 24–30 fps for that speed only.
- A still frame is one draw, with no timer.
- The background blur setting is done inside the canvas (lower resolution, or `ctx.filter` on the tiny canvas). **Never put a CSS `filter` on a full-screen layer that changes.**
- Pause when:
  - the tab is hidden (already done)
  - the window has been unfocused for 30 s
  - there's been no input for 2 min
  - Saver mode is on
  - the system asks for reduced motion
- Resume on focus or input from the same point, without a jump.
- It must look the same: compare old and new screenshots for every gradient style in light and dark. Remove the dead CSS.

### 1.4 Uploaded backgrounds
- **Pictures:** blur is applied once. Either the server makes a blurred copy per asset and blur value (like it already makes poster frames, cached), or the client blurs it once into an image. There's no live CSS filter on the full-screen layer.
- **Animated pictures and videos:** Saver shows the still frame. When playing, blur via a downscaled canvas or not at all, never `filter: blur` on a playing video. They follow the same pause rules as 1.3.

### 1.5 Endless animations
List every `infinite` animation and `requestAnimationFrame` loop. Known ones:
- `app.css`: progress-sweep, shimmer, wave, effort-*
- Code page: GitView, CodeJobList, CodeThreadView, controls, parts
- dictation
- music: NowPlayingCard, YouTubeCheck
- DayPlanWidget, NewSketchDialog, Island

The rules:
1. An animation runs only while what it shows is active and on screen (unmount it, or use an IntersectionObserver).
2. It animates only `transform` or `opacity`. `.shimmer` animates `background-position`, which repaints every frame; give it a compositor-only version.
3. It stops in Saver and under reduced motion. Functional indicators become static, or stepped at most 4 times a second.

### 1.6 Idle wake-ups (frontend, extension, Anemo Desktop, Android)
**Frontend**
- `devices/api.ts` and `providers/api.ts` poll every 15 s. Invalidate them from the app event stream instead (`useAppEvents`, `/api/events`; add events where they're missing), with at most a slow fallback.
- Check every `refetchInterval` and `setInterval`. None may run while the data can't change or the view is hidden. Saver multiplies the remaining intervals by 4.

**Browser extension**
- The 1-minute heartbeat alarm wakes the service worker all day. Keep it only while it's needed; otherwise rely on the server pushing.
- The 1-second intervals in the Notes and Focus views run only while those views are visible.

**Anemo Desktop** (C#, runs on the laptop all day)
- `Updater` ticks every 5 s. Sleep until the next check is due instead.
- Look at whether the 20 s ping and the 30 s offer can be merged or made longer. Keep the 65 s silence timeout consistent with them.
- The `DeviceFiles` sweeper runs every 30 s. Run it only while there are transfers.
- On battery (Windows power status, and its macOS equivalent), make non-critical timers longer.
- Raise the version. Tests must show that reconnecting and Code jobs still work.

**Android**
- Look for wake locks, polling and foreground services that keep the phone awake. Fix what's clearly wasteful (with a version bump).

### 1.7 Guards and measurement
- **An e2e power guard** (Playwright), with the gradient and glass on:
  - **Saver** (fake `getBattery` reporting "discharging"): no infinite animation running (`document.getAnimations()`) and no canvas redraws for 3 s.
  - **Full:** at most about 16 canvas redraws a second.
  - **Blur off:** no element has a computed `backdrop-filter`.
- Unit tests for how the power mode is worked out.
- Write `docs/perf/power.md`:
  - what costs power in a browser app (blur over moving content, filters on animated layers, endless animations, polling)
  - the rules above
  - how to measure: Windows GPU counter `Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage'`, and Chrome DevTools > Rendering > Frame rendering stats

Artem's assistant measures on the laptop after the deploy and adds the numbers.

---

## Phase 2 · Audit (a docs-only PR, opened right away)

**Read everything.** Read the whole codebase with read-only sub-agents on haiku or sonnet, one per area:
1. backend runtime + tools
2. backend features
3. frontend app + features
4. desktop
5. android
6. extension
7. side containers + CI/deploy

They report facts with `file:line`, not opinions.

**Run tools:**
- knip (unused files, exports, dependencies)
- the no-cycles check or madge
- vulture
- a bundle report
- a list of the largest files
- ruff and mypy warning counts
- the slowest tests (pytest `--durations`, e2e times)
- Docker image sizes

**Look for:**
- **Waste:** CPU, GPU, network, battery, the database (N+1 queries, missing indexes, over-fetching), re-renders, large bundles, needless polling.
- **Code health:** files over 600 lines, god objects, duplicated logic, inconsistent patterns, dead code, leaking boundaries, unclear names, risky code without tests.
- **Bugs and risky edge cases.**
- **Security smells.**
- **Daily-use friction:** too many clicks, dead ends, slow screens, things that don't work the same on phone, tablet and desktop.
- **Feature gaps** against phase 5.

**Write it up.** Put the findings in `docs/audits/2026-11-30-round-5.md`:
- ranked by impact against effort, with file references
- the backlog for phases 3–5 that follows from them: every finding maps to an item, or gets a reason why not

Open it as a **docs-only PR right away**, so Artem can read it while you continue.

**Then adjust phases 3–5.** The items below are the minimum. Add what the audit justifies, and reorder within a phase if it helps. Don't drop a listed item without writing why in the audit.

---

## Phase 3 · Cleanup (behaviour unchanged)

Goal: code that a newcomer, and Artem (who is learning), can find their way around and change safely.

**Split the biggest files along their natural seams**, one responsibility per module:

| Side | File | Size |
|---|---|---|
| Backend | `runtime/agent.py` | 76 KB |
| Backend | `tools/builtin/computer.py` | 70 KB |
| Backend | `features/plugins/calls.py`, `service.py`, `manifest.py` | 40–52 KB each |
| Backend | `features/automations/service.py` | 51 KB |
| Backend | `runtime/script_run.py` | 47 KB |
| Backend | `tools/builtin/schedules.py` | 40 KB |
| Backend | `features/conversations/service.py` | 38 KB |
| Backend | `tools/builtin/docs.py`, `tasks.py` | about 36 KB each |
| Backend | `features/properties/service.py` | 33 KB |
| Frontend | `features/chat/components/Composer.tsx` | 36 KB |
| Frontend | `features/music/player/controller.ts` | 32 KB |

Plus whatever the audit finds.

**Delete dead code** found by knip and vulture. First check for dynamic use: tool names, the plugin SDK, i18n keys, routes.

**One way to do each thing.** Merge duplicated logic into one helper. Use one pattern each for data fetching, dialogs, forms, errors and settings access.

**Add a ratchet so it stays clean.** A CI check fails when a non-generated source file grows past about 600 lines. Today's offenders go on an allowlist that may only shrink. No new import-boundary exceptions.

**Tests stay green and keep their meaning** (moves only). Write characterisation tests before splitting poorly tested code.

**Docs.** Update `docs/code-map.md`. Keep `CLAUDE.md` short, because it's in every job's context.

**PRs.** One per area (backend runtime/tools, backend features, frontend), each small enough to review.

---

## Phase 4 · Efficiency

- **Tool specs:** about 27k tokens of every request, the biggest remaining cost. Send only the tools a run may use.
  - Automations already list their tools: send only those.
  - Chats: tool groups chosen per project or agent profile, fixed for the chat's lifetime so the prompt cache stays valid. The default stays "all tools", so nothing changes unless someone chooses.
  - Measure tokens before and after.
- **Long lists:** virtualise them (messages in long chats, documents, tasks; `@tanstack/react-virtual` is already a dependency), or use `content-visibility: auto`. Scroll restoration (spec 30) must keep working.
- **Exact-time jobs:** reminders wake the scheduler at their due time instead of waiting for the 30 s tick.
- **First load:** measure the entry bundle. Lazy-load heavy parts (diagrams, charts, sketch, the music player, the Code page) where they aren't already. Add a size budget in CI.
- **Backend:** fix the N+1 queries and missing indexes the audit found. Add ETags on hot lists where it helps.
- **Docker:** healthchecks (Docker 25+ syntax) in the prebuilt and ZimaOS compose files.
- Put before/after numbers in every PR.

---

## Phase 5 · Daily life: second brain, planning, automation, work optimisation

**The goal.** Anyone using Anemo runs their whole day from it. Every feature here improves one step of the daily loop: **capture → organise and recall → plan → do (yourself or delegated) → review**, on phone, tablet and desktop.

**The competition.**
- **Claude Duet** (Anthropic, research preview Nov 2026) is a proactive agent app:
  - a morning brief
  - checks your apps every few hours and messages you only when something needs you
  - works in its own VM while you're away
  - before it sends, pays, signs or deletes, it shows exactly what it will do and waits
- **Grok Bot** (xAI, Aug 2026) is a team of persistent agents with their own computer:
  - presence: you can see which agent is working, waiting or blocked
  - a view of the agent's computer that you can take over
  - inline cards instead of prose
  - routines that show up in the transcript

**Anemo's edge:** self-hosted; your own devices and data; a real planner that works without the model; frugal with tokens and battery.

**Principles for every feature:**
- **Build on what exists, never build a parallel system.** That means:
  - the Needs you and Briefing widgets on Home
  - Day plan & review (spec 31)
  - the daily note
  - properties and views
  - links and backlinks
  - the activity log with undo
  - runs and approvals
  - triggers
  - push and Discord notifications
  - embeddings
  - the extension's capture
  - the Ctrl+K palette and the shortcut registry
- **Deterministic first.** Parsing, scheduling, signals and stats are plain code. Use the model only where judgement adds real value: on the background model, batched, with caps, and never when nothing changed.
- **Agent tools.** Extend the existing ones (e.g. new fields on the task and event tools) rather than adding new tools. The tool list is in every request.
- **Power and privacy.** No new polling in the browser; use the event stream. Server-side refreshes use conditional requests and backoff. Data leaves the server only where the user set that up.
- **Every feature gets:**
  - a short spec in `docs/specs/`
  - unit tests plus one e2e flow
  - uk/ru translations
  - screenshots on phone, tablet and desktop
  - an updated `docs/features.md`

**Build order:** 5.1 → 5.9 unless the audit shows a better order (explain it). Each feature is finished, with its PR ready, before the next starts. Whatever isn't built when the round ends stays as a spec.

### 5.1 Capture anything in two seconds
- **Quick add with instant parsing**, no model:
  - **Where:** a Ctrl+K mode plus its own shortcut, the phone's ＋ tab, and tablets.
  - **What it reads while you type:**
    - dates and times ("tomorrow 14:00", "fri", "in 2 days")
    - durations ("~45m")
    - repeats ("every monday")
    - project, tags, priority, reminder
  - Pick one syntax, consistent with any that already exists, and show it in a hint. Recognised parts appear as chips you can remove.
  - **Enter** saves. A switch picks task, event or daily-note line. **Ctrl+Enter** hands the text to Anemo instead.
  - **Languages:** English, Ukrainian and Russian (the app's locales), plus Norwegian bokmål if it's feasible.
- **Share to Anemo.** Add a PWA `share_target` for text, links, images and files. It opens a capture sheet:
  - save as a task, a note, into a document or onto the daily note
  - Ask Anemo
  - Sort later
- **PWA shortcuts** (long-press the app icon): New task, Capture, Today, New chat.
- **Save from chat.** Every message, and any text selected in it, gets "Make a task", "Add to a document" and "Add to daily note".
- **To sort.** "Sort later" items land in Inbox → To sort. The background model suggests what each one is: a task with a date, an event, a note for some document, or a memory. It runs batched, once per new item. One tap accepts a suggestion; you can edit it first.
- **Anemo Desktop.** A global hotkey opens a small capture box that uses the same parser through the API (version bump).

### 5.2 Your real calendar
- **Subscriptions.** Add any ICS/webcal URL (Google, Outlook/Teams, iCloud, a school timetable). Each has:
  - a name, a colour and a project
  - "counts as busy"
  - a refresh interval (default 30 min)
- **How they're fetched.** The server uses ETag / If-Modified-Since and backoff, through the safe HTTP client. It handles RRULE, EXDATE, RECURRENCE-ID, time zones and all-day events.
- **The events** are read-only and show where they come from. Changes and removals in the feed are mirrored, using the existing `source` and `external_key` fields.
- **Publish.** A private, revocable feed URL (secret token) with Anemo's events and, optionally, the time blocks (5.3). The phone's own calendar and widgets then show your plan.
- The Day plan and the scheduler read busy time from all calendars. Two-way sync is in 5.10.

### 5.3 Planning that keeps up with the day
**The problem today.** The Day plan agent schedules tasks by setting their due time and writes the whole list into the plan document. Re-planning creates duplicate tasks: on 30 Nov, "Polish Anemo (continued)" became a second task. Every update repeats the whole list. Keep existing tasks and plans working while you fix this.

- **Estimates and do-dates.** Tasks get an optional estimate (minutes) and a **do-date** ("when I'll do it") separate from the **due date** (the deadline). Without an estimate, a task counts as 30 min for planning.
- **Time blocks.** A block is a slot on the calendar for a task, or a plain-text block like "Lunch".
  - A task can have several blocks.
  - Blocks show in the calendar in their own style; drag to move them, drag an edge to resize.
  - On desktop and tablet, drag a task onto the calendar to block time. On phones, "Schedule" suggests free slots.
- **A deterministic scheduler.** "Plan my day" and "Plan my week" draft blocks from:
  - free and busy time in all calendars
  - working hours and preferred focus hours (a setting)
  - priorities, deadlines and estimates

  It respects breaks and a maximum focus length. You apply the draft. The Day plan agent starts from it and only adjusts and explains, which is fewer tokens. Re-planning moves blocks and never duplicates tasks. The plan document keeps one current timeline plus a one-line change log.
- **Roll-over.** At the evening log, unfinished blocks move to tomorrow in one tap (or automatically, as a setting). A task postponed three times asks: split it, hand it to Anemo, give it a date, or drop it.
- **Deadlines at risk.** Compare the remaining estimates with the free time before each deadline (a task's or a project's) and warn early. For example: "Thesis: about 6 h left, 4 h free before Mon 7 Dec."
- **Weekly review.** The Sunday summary becomes interactive:
  1. last week, planned against done, and focus hours per project
  2. the deadlines ahead
  3. a sweep of stale tasks (open more than 14 days without a date): schedule / later / drop, one tap each
  4. up to 3 priorities for the week
  5. "Plan my week"

### 5.4 Needs you: one place for what matters now
Extend the existing Needs you widget (approvals, memory suggestions, failed automations, overdue tasks) into an attention feed worked out by rules. It shows at the top of the Inbox, on Home and in the Island.

- **New signals:**
  - deadlines at risk
  - events starting soon that have prep (5.7)
  - waiting-for tasks whose follow-up date has passed
  - stale high-priority tasks
  - captures to sort
  - roll-over decisions
  - ended Code jobs and PRs waiting for review
  - calendar conflicts
  - devices that are usually online but are offline
  - signals from plugins and MCP servers, through a small provider interface
- **Each signal has** a level (urgent / today / fyi), a reason, and actions you can use in place: approve, snooze, open, schedule, done.
- **Notification levels:**
  - Urgent pushes at once.
  - The rest waits in the app or goes into a digest.
  - Quiet hours end with a digest.
  - A running focus session holds everything but urgent until it ends ("3 things came in while you focused").
- **No model calls.** The morning brief (Day plan) gets the feed as its input.

### 5.5 Live cards in chat and exact approvals
- When a tool creates or changes something, the transcript shows a live card for it with its current state and quick actions instead of text. That covers tasks, events, blocks, documents, automations, files, device actions, Code jobs and notifications. Quick actions: done, reschedule, open, undo through the activity log.
- Approval cards show exactly what will happen:
  - the diff for document and file edits
  - the full text of messages
  - the command for shell
  - the list for bulk changes
- Buttons: Approve / Deny, and Edit-then-approve where that's safe.
- Tokens don't change: cards are built from tool results the frontend already has, and the model sees the same text as before.

### 5.6 Hand a task to Anemo, see who's working, take over when needed
- **Hand to Anemo.** Any task gets this button. It starts a background run with the task as its brief: title, notes, checklist, attachments, links and the project's instructions.
  - The task shows the run's live state.
  - Results (documents, files, notes) are attached to the task.
  - When the run ends, the task moves to "waiting for your review" with a notification.
  - Any approvals the run needs also show on the task.
- **Presence:** one consistent "working" state for everything that runs (chats, automations, sub-agents, Code jobs, device actions, handed-over tasks):
  - states: working / waiting for you / blocked / done
  - the current step on hover or tap
  - shown in the Rail, the tab bar and the Island
  - no extra polling (it uses the event stream)
- **Hand-over:** the agent may hit something only the user can do: a login, a CAPTCHA, 2FA, confirming a payment. That can happen in the sandbox browser, the user's Chrome or on a device. Then the agent pauses with a "Your turn" card that opens the Browser panel or the device. "Done, continue" resumes the same run with a fresh look. Build it on `ask_user` and the browser panel. The agent never solves CAPTCHAs itself.

### 5.7 Second brain: related things, people, meetings
- **Related.** Tasks, documents, events and chats show related items in their side panel (a section on phones). "Related" means:
  - by meaning, when an embedding model is set
  - plus links, backlinks, shared people and shared tags

  It's worked out when the item is opened and cached per version. Without an embedding model it falls back to words.
- **People.**
  - A person is a document of type `person`: name, how you know them, contact details, birthday, notes, gift ideas.
  - A People view lists them.
  - Birthdays become yearly reminders.
  - Mentioning a person in a task, event or document links to them.
  - A person's page shows everything linked: tasks, events, documents, chats.
- **Meetings.**
  - **Before:** 30 min before an event (a setting) that has linked people, a project or documents, a prep card appears in Needs you and the Island. It shows the last notes with them, open tasks and promises, and related documents. Optionally the background model adds a short brief (a setting, cached).
  - **After:** "Add notes" creates a meeting-notes document linked to the event and the people. "Find action items" turns the notes into suggested tasks for you to confirm.

### 5.8 Automation recipes
Automations are powerful but hard to start with. Artem himself has only the built-in Day plan.

- Add a **Recipes** section on the Automations page: ready-made automations explained in plain words. Each shows when it runs, which tools it uses and its estimated cost per run.
- "Set up" opens the normal create flow, pre-filled; the user confirms it.
- At least these recipes, each tested:
  - weekly review reminder
  - stale-task sweep
  - sorting captures
  - birthdays (a script, no model)
  - a summary when a Code job ends
  - watching a web page for changes (with a change check)
  - a daily journal prompt
  - monthly bills (repeating tasks)

### 5.9 An instant app, with an opt-in offline copy
Today only the app's own files are cached, never your data (features.md, "On your phone"). **That stays the default.**

- Add a per-device opt-in, "Keep a copy on this device". It persists the query cache in IndexedDB, and it's cleared on logout or with one button. With it on:
  - pages open instantly with the last data
  - captures (5.1) queue while offline and sync when the connection is back, with conflict rules
- A service worker caches the app with a safe update flow (the app's existing update notice). **It must never serve stale code after a deploy.**
- The offline state is clearly shown.

### 5.10 Specs only, not built this round (for Artem to decide before the next one)
- **Email:** IMAP/SMTP (works with Gmail app passwords, Outlook, Fastmail and Proton Bridge). Triage, drafts, sending only with approval. Include a threat model for prompt injection through mail.
- **Two-way calendar sync** (CalDAV, Google).
- **Automation suggestions:** Anemo notices repeated manual work in the activity log and offers to automate it (weekly, on the background model).
- **Onboarding for new users:** first-run setup (provider, what they'll use Anemo for, recipes) and imports: Obsidian or Markdown folders, a Notion export, Todoist/TickTick CSV, ICS.
- **Time per project and client,** from focus sessions and blocks, with an invoice summary.
- **Focus everywhere:** Windows focus assist through Anemo Desktop, Android do-not-disturb.
- **An auto-approve classifier:** a cheap model decides whether an action that would ask is clearly what the user asked for and low-risk. Include a threat model.
- **Spaced repetition** for things you want to learn.

---

## Phase 6 · Wrap-up
- Update `docs/code-map.md`, `docs/features.md` and the README (add the phone/tablet layout and the new daily loop).
- Send the final message described under "How the job works", including the scorecard.

## Not in this round
- ChatGPT plan provider (spec 32: waiting for Artem's OK)
- Plugin context hook (spec 29: 4 decisions open)
- Anemo away from home (WireGuard or Discord DMs: not decided)
- A Rust rewrite: no. The GPU cost is the browser's compositor and doesn't depend on the language, and the backend mostly waits on model APIs and the database.
