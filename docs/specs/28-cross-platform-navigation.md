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

---

## Implementation notes (PR for this spec)

Decisions made while building it; the deviations are also listed in the PR.

### Device classes and breakpoints

| Class | Width | Shell |
|---|---|---|
| phone | < 768 px (`md`) | top bar + bottom tab bar (`app/MobileTabBar.tsx`), More = launcher sheet |
| tablet portrait | 768–1023 px | rail; places with a panel show list → detail (the panel is the list until an item is opened), the panel also opens as a drawer by tapping the active rail item |
| tablet landscape / desktop | ≥ 1024 px | rail + context panel side by side (260 px below 1280, 280 px from 1280) |

**Deviation:** the spec's phone boundary is 640 px; the app's pages already switch their own layouts at `md` (768 px, `DESKTOP` in `hooks/useMediaQuery.ts`, and hundreds of `md:` / `max-md:` classes), so the shell switches there too. One boundary for shell and pages keeps the 640–767 band from getting a tablet shell around phone page layouts. The device class comes from one hook, `useDeviceClass()` (`hooks/useDeviceClass.ts`): `'phone' | 'tablet' | 'desktop'` with `lg` (1024) as the panel boundary; touch rules use `pointer: coarse`, not width.

### Navigation model (B0, done)

- `chats` is a `PageId` (always on). `PAGE_INFO.chats.alsoAt = ['/c']`; the new-chat page `/` counts as Chats for the rail and the panel.
- `navigation.pinned` = the rail, `navigation.more` = the launcher, `off` = off. `navigation.phone_tabs` = the phone's four tabs (More required); `normalizePhoneTabs` keeps them valid.

### Shell files

- `app/AppLayout.tsx`: phone → `TopBar` + `MobileTabBar`; tablet/desktop → `Rail` + `ContextPanel` (if the place has one) + the page column (`TopBar` + `<main>`). The old `Sidebar`, `SidebarRail`, the phone drawer (`SidebarDrawer`, `useSidebarSwipe`) and `PagesFolder` go away; the chat list moves into the Chats panel.
- `app/Rail.tsx`: 72 px, icon with label under it, badges (Inbox count, Memory, Runs). Pinned places in order, a separator, **All** (launcher popover); at the bottom Search (palette) and the avatar (menu: Profile, Settings, Sign out). Plugin pages and saved views are in the launcher, not the rail.
- `app/ContextPanel.tsx` + `app/placePanels.tsx`: which place has a panel and what it shows. Chats: `features/chat/components/ChatsPanel.tsx` (header "Chats" + new-chat button, filter field, project chips, Pinned/Today/Yesterday/This week/older groups; reuses `ConversationList` items). Documents, Code and Settings already lay out their own list next to the content; they keep it as their panel (same width, same place right of the rail) rather than moving it into the shell. Tasks, Calendar, Home, Inbox and the rest: no panel. `Ctrl+\` (the existing `app.sidebar` shortcut) collapses/expands the panel; the state stays in `sidebarStore` (`collapsed`).
- `app/Launcher.tsx` (`LauncherContent` used by the rail popover and the phone sheet): search field (opens the Ctrl+K palette with what is typed), Recent (last 4 opened items of any kind, `app/recentStore.ts`, `anemo.recent`), tiles in groups Work (Tasks, Calendar, Documents, Files, Projects), Agents (Code, Automations, Runs, Profiles & Skills, Memory, Activity), You (Focus, Music, Stats, Devices), Plugins (plugin pages) and saved views; pinned tiles carry a pin mark; `G`-letter hints; drag a tile onto the rail to pin it (HTML drag and drop, desktop). Settings is a tile too.
- `G` then a letter (`features/shortcuts/registry.ts`, `goto.*`): h Home, i Inbox, m Chats, t Tasks, c Calendar, d Documents, f Files, p Projects, k Code, a Automations, r Runs, l Profiles & Skills, y Memory, v Activity, o Focus, u Music, s Settings. `Ctrl+1…9` open the rail's pinned places in order (browsers keep Ctrl+1…8 for their tabs in a normal window; in the installed app and the desktop client they reach Anemo).
- **Project scope per page:** `app/projectStore.ts` keeps one scope per place (`scopes[pageKey]`), default **All projects**; `useScope()` reads the current page's. The chip (`ScopeControl variant="chip"`) sits in the page's header (`TopBar`, next to the title) on the pages that filter by project. The persisted key stays `anemo-project` (zustand `version` 1 migrates the old single scope to… nothing: every page starts at All projects, as the spec asks). A new chat started while the Chats panel is filtered to a project goes into it (`chats` scope).

### Not done / changed from the spec

Listed in the PR as they come up.

Part B (tablet and desktop shell):

- **The phone menu stays for now.** The phone drawer (`Sidebar.tsx`, now only the phone menu, with `useSidebarSwipe` and `PagesFolder`) still holds the phone's chat list; part C replaces it. The desktop `Sidebar`/`SidebarRail` are gone. *(Part C removed it.)*
- **Tablet upright, `/chats`:** the list full width is the existing All chats page (search, filters, bulk actions), not the panel stretched. `/c/:id` has a back button to it there (`md:max-lg`).
- **Launcher groups:** a page of no group (Home, Inbox, Chats) that is taken off the rail gets a tile at the start of Work, so it is never out of reach. Sketches has no page of its own, so no tile. Stats and Devices (a Settings section) are tiles in You, next to Settings.
- **The rail shows only pinned places**: the old sidebar's "the page from More you are on joins the list" is not kept; the launcher marks nothing as current either.
- **No New chat button outside Chats** on tablet and desktop (the mockup has none): the Chats panel's ＋, `G` `M`, or "New chat" in Ctrl+K.
- **The chip on a new chat (`/`) and the Chats panel's chips are one choice** (the `chats` scope); the panel has All + projects, the chip also offers Uncategorized.
- **Dragging a tile onto the rail** is covered by unit tests, not e2e: it changes the rail for every test running at the same time.
- `app/recentStore.ts` joins the shared stores that features may import (`.dependency-cruiser.cjs`), like `projectStore`.

Part C (phone):

- **Tab bar** (`app/MobileTabBar.tsx`): the four `phone_tabs` with the ＋ between the second and the third; the current tab comes from `pageAt()` (`activeTab`): a chat is Chats', `/` is the ＋'s, any page that is no tab (Settings, Files, a plugin page…) is More's. Short names on the tabs ("Docs"). Not on a conversation (its message box has the bottom edge), as before.
- **More sheet** = `LauncherContent narrow`: one "All pages" grid of four with every page that is **not a phone tab** (the mockup leaves Home, Chats and Tasks out), plus Stats, Devices, Settings, plugin pages and saved views; Home, the Inbox and Chats get a tile when they are no tab (a phone has no rail). No rail pins, no G-letters. The pull bar is the `.sheet::before` every phone sheet has.
- **Settings > Pages:** the lists are "Rail", "All pages" and "Off". Phone tabs: each slot offers the pages that are on and More; a tab already in another slot swaps with it (`setPhoneTab`); the slot holding More offers only the other tabs, so More can move but not go (`phoneTabChoices`). `#phone-tabs` scrolls to the card (More's "Edit tabs").
- **List → detail.** `/chats` on a phone is the Chats panel as a page (`ChatsPanel variant="page"`): title and search button in the top bar (the filter field opens from it), chips in a row that scrolls, rows with the time. The list API has no preview text, so a row shows a second line only while searching (the matching text). The old All chats page (filters, archive, bulk actions) is behind the page's ⋯ (`/chats?all=1`) and any `/chats?…` address. Back buttons (a chat's, an open document's, a Code job's) go **back in the history** when the entry before was the list, else follow their link (`hooks/historyTrail.ts`: the app notes the address of each history entry by React Router's `idx`). A chat's back goes back to whatever page of the app opened it (Home's Continue, the Inbox…), except a new chat's empty page, and to `/chats` otherwise; its label is "Back". Android back and swipe-back are plain history; `useBackToClose` only takes them while an overlay is open.
- **The drawer is gone** with `Sidebar.tsx`, `PagesFolder.tsx`, `useSidebarSwipe.ts`, `MenuButton`, the drawer state of `mobileNavStore` (it keeps the `RouteHandle` type), and what only the drawer used: `ConversationList` (`ChatRow` moved to `ChatRow.tsx`), `ViewLinks`, `PluginLinks` and `ScopeControl`'s field variant. `.drawer` now only serves a tablet's panel drawer.
- **Home:** the phone header keeps #154's compact title ("Good afternoon · Sun, Nov 29") with the bell (Inbox + count) and the avatar at the right; the avatar opens a menu with Edit layout (moved there from the header), Profile and Settings. **Running**: no job reports a progress value, so the bar is the share of the job's to-do list that is done when it has one, otherwise a sliding band (static under reduced motion); the time is how long it has run. Both new widgets fold to a line while empty (`useEmptyNote`) and sit at the end of the default layout on wider screens. The backend does not check widget ids, so no API change.
- Not done here (part D, tablet): the tablet-portrait list → detail still uses the All chats page for `/chats` (the phone list could serve it too), Docs and Code there keep their own lists; the e2e for list → detail at 820 px.
