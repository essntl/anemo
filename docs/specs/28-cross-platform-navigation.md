---
type: brief
status: active
---
# Spec: cross-platform navigation and layout (phone, tablet, desktop)

Approved direction: Artem, 29 Nov 2026, from the [redesign proposal](/documents/01a2273d-0df2-7856-933c-8ed7e084b64f) and its mockups. Built as a continuation of the Home/mobile redesign session (PR #154), not as a separate parallel job.

Mockups: `projects/anemo/ui-review/png/` (also on the VM in `C:\Users\drift\anemo-mockups\png` and `\html`). Live screenshots before the change: `C:\Users\drift\anemo-mockups\live`.

## Goal

Anemo works well on all three: **phone**, **tablet** (Artem uses one for admin work: tasks, documents, Code jobs) and **desktop**. Navigation follows how often a place is used: daily places are one tap away, everything else is one step away in a launcher, and search is a shortcut, not the only way.

## Decisions (Artem, 29 Nov)

- The desktop rail has **labels under the icons**, as in the mockup.
- **Inbox is in the rail.**
- Phone tabs are **customizable**. Defaults: Home, Chats, ＋ (new chat), Tasks, More.
- Titles:
  - **Code jobs get a short title** written by the background/maintenance model. Today they show the first line of the prompt.
  - Chats keep their existing AI titles, with no regeneration.
  - Documents always show their own title.
- Typography and sizing consistency is part of this work, not a later round.

## 1. Foundation (first)

- **Type scale:** 6 tokens, 12 / 13 / 14 / 15 / 18 / 24 px (`--t-xs` … `--t-2xl`, Tailwind `text-xs…text-2xl` mapped to them). Replace every arbitrary `text-[Npx]`; today there are ~1,060 arbitrary px values, including 12.5, 11.5, 13.5 and 14.5. Nothing below 12 px. Chat prose is 15 px.
- **A lint rule** that rejects new arbitrary `text-[…px]` (and arbitrary spacing where a scale step exists).
- **Content widths:** `--content-max` ≈ 960 px for pages, 760 px for the chat column. Wide content (tables, code, boards) may grow. Every page uses the same width rules. Today Tasks stretches to 2,500 px while Inbox and Settings are narrow columns.
- **One page anatomy** (`PageHeader`):
  - title + count
  - filters as chips
  - one primary button
  - the rest in a `⋯` menu
  - the same position on every page
- **No white flash:** the dark/light background is set in `index.html` before the JS loads, from the stored theme.

## 2. Desktop (≥ 1280 px)

- **Rail** (≈ 72 px, labels under the icons): Home, Inbox (badge), Chats, Tasks, Calendar, Docs, Code; a separator; **All** (launcher). Search and avatar sit at the bottom. The existing `navigation` setting maps to it: pinned = rail, more = launcher, off = off. `Ctrl+1…9` open the pinned places in order.
- **Context panel** (≈ 280 px, collapsible with `Ctrl+\`) shows only the current place's content:
  - Chats: the chat list with project chips, plus Pinned / Today / Yesterday / This week groups.
  - Docs: the document tree.
  - Code: jobs, with short titles.
  - Settings: its sections.
  - Tasks, Calendar, Home and Inbox have **no panel**.
  - The global chat list in the sidebar goes away.
- **Launcher ("All")** is a popover from the rail:
  - a search field (the same as Ctrl+K)
  - **Recent** (the last 4 items of any kind)
  - every page as tiles in groups: Work (Tasks, Calendar, Documents, Files, Projects, Sketches), Agents (Code, Automations, Runs, Profiles & Skills, Memory, Activity), You (Focus, Music, Stats, Devices), Plugins (plugin pages)
  - `G`+letter hints on the tiles
  - drag a tile onto the rail to pin it
- **`G` then a letter** jumps anywhere (registered in `features/shortcuts/registry.ts`).
- **Project scope:** the hidden global "Uncategorized" picker becomes a **filter chip per page**, "All projects" by default. A new chat started while the Chats panel is filtered to a project goes into that project.

## 3. Phone (< 640 px)

- **Tab bar:** 4 customizable slots plus the fixed ＋ in the middle. Defaults: Home, Chats, ＋, Tasks, More. The tabs are set in Settings > Pages, separately from the desktop rail (per device class, stored on the server).
- **More** opens the launcher as a **bottom sheet** (swipe up/down, grabber):
  - a search field at the top
  - Recent as a horizontal row
  - all pages as a 4-column grid with badges (Inbox, Memory)
  - "Edit tabs"
- **List → detail:** Chats, Docs and Code show the list full screen; opening an item pushes the detail with a back button. Android back and swipe-back work.
- **Home** follows the mockup and builds on PR #154: a greeting plus bell, "Needs you" as chips, Today, Running jobs with progress, Continue (recent chats).
- Touch targets are at least 44 px.

## 4. Tablet (640–1279 px), new

Today the tablet gets the desktop UI squeezed: things overflow, need scrolling, are too small, and text is cut off. Tablet is its own layout:

- **Rail** as on desktop (labels), no tab bar.
- **Context panel:**
  - **≥ 1024 px** (landscape): side by side with the content (≈ 260 px).
  - **< 1024 px** (portrait): list → detail like the phone. On Chats/Docs/Code the list fills the content area until an item is opened. The panel can also slide over the content as a drawer (tap the active rail item again).
- **Input, not only width:** with `pointer: coarse` (touch), targets are ≥ 44 px, and hover-only actions (message meta row, row actions) are visible or in a `⋯`/long-press menu. A touch laptop and a tablet in landscape at ≥ 1280 px get the desktop layout with these touch rules.
- **Text never vanishes:** titles wrap to 2 lines instead of truncating to nothing. No fixed `min-width`s that force page scrolling. Tables and boards scroll horizontally **inside** their box, never the page.
- **Home:** 2-column widget grid. **Task board:** columns scroll sideways with snap. **Calendar:** week/agenda by default in portrait. **Code:** job list → job view, the Git tab reachable.
- The type scale is the same as desktop. Elements are not shrunk; layout is what changes.

## 5. Code job titles (backend)

When a Claude Code job starts (and for existing jobs without one), the background/maintenance model writes a short title (≤ 60 chars, e.g. "Token costs round", "Inbox mobile overflow fix") from the prompt. The prompt is still kept and shown in the job view. The title is used on the Code page, in the Inbox, in notifications and in `code_status`. Chats and documents are unchanged.

## Out of scope

Inbox filter consolidation (already a queued follow-up), the Settings section grouping, and colours and visual style beyond the type scale and widths.

## Done when

- Playwright screenshots of Home, Chat, Tasks, Documents, Code, Inbox, Calendar and Settings exist, with before/after in the PR:
  - 390×844 (phone)
  - 820×1180 (tablet portrait)
  - 1180×820 (tablet landscape)
  - 1440×900 and 2560×1440 (desktop)
- No horizontal page scroll and no cut-off titles at any of those sizes.
- No arbitrary `text-[Npx]` left; the lint rule is on.
- e2e covers: the rail, the launcher, `G`+letter, the phone tab bar + More sheet, list → detail on phone and tablet portrait, customizing the phone tabs.
- `ci-remote.sh` is green. Not merged without Artem.
