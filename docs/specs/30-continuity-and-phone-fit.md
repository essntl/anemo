---
type: brief
status: active
---
# Spec 30: workspace continuity and phone fit (follow-up to spec 28)

Artem's review of the merged redesign on his phone and desktop (29 Nov 2026, 19:32). Principle: **Anemo is one cohesive workspace. Leaving a place and coming back must put you where you were, with what you were doing intact.** Nothing on a phone may scroll sideways unless it is a deliberate chip row.

## 1. Continuity (all platforms)
- **Rail/tab items restore the last place in their section.** Clicking Chats while elsewhere reopens the last open chat, not the chat picker. Same for Docs (last document), Code (last job), Tasks/Calendar (last view and filters), Settings (last section). Clicking the item again while already in that section goes to the section's root (list), like mobile tab bars.
- **Composer drafts per chat.** The message box keeps unsent text (and pending attachments where possible) per conversation, per new-chat, and per Code job's "Queue a message" box. Restored on return, survives reload (localStorage), cleared on send. Same for the Add task quick-entry.
- **Scroll position** of a chat / document / job log is restored when you come back.
- Audit the rest for the same kind of hole (open panels, selected tabs like Job/Git, the Inbox filter) and fix the cheap ones; list the rest in the PR.

- **Files: picking a project always takes you to its folder.** Today, if you browse out of the selected project's folder by hand, the chip stays on "Anemo" (dimmed), and picking Anemo again does nothing, so the only way back is to pick another project first. Fix: picking the project always navigates to its folder, even when it's already selected. While you're outside it, the chip stays dimmed and one tap on it brings you back. Browsing folders by hand does **not** change the shared project for the other pages.

## 2. Phone fit
- **No sideways scroll anywhere.** Add an e2e check at 360, 390 and 412 px wide on every page and on open sheets: the page and its containers do not scroll horizontally, except an allowlist of chip rows.
- **More sheet / launcher:**
  - The tiles scroll sideways. They must be a 4-column grid that wraps.
  - "Automations" breaks into "Automation / s". Labels stay on one line.
  - The search field autofocuses, so the keyboard covers half the sheet. Don't autofocus on touch.
- **Tasks:**
  - The ⋯ menu holds only "Trash". Rule: **no ⋯ menu with a single item**. Show that action directly, or move Trash somewhere sensible (e.g. the bottom of the list or a filter).
  - The rows have both a › and a ⋯. Keep one way in: the row opens the task, the ⋯ holds the actions.
  - The quick-add placeholder is cut off ("…#err"). Use a shorter placeholder on phones.
  - The square purple ＋ doesn't match the other header controls.
- **Code job on a phone:**
  - There are two header rows (Job/Git, then back · Running · sub-agent dropdown · Cancel job).
  - The row scrolls sideways, and "Cancel job" wraps onto two lines.
  - Redesign it as one compact header: back, short title, status, and a ⋯ holding Cancel and Git.
  - The sub-agent picker becomes its own full-width control or a sheet. It's clunky on desktop too, so tidy it there as well.
  - The "Queue a message" placeholder wraps.
- **Generally:** any control that wraps or forces scrolling on a 360–412 px phone is a bug.

## 3. Motion: one system for every page
Artem (29 Nov, 20:04): the transitions between Chats and Inbox are nice, while the other pages feel like an afterthought. Spec 28 didn't cover motion at all.

**What exists (origin/main):**
- `motion` v14, loaded lazily, with spring presets in `lib/motion.ts`.
- View Transitions turned on for every link in `app/router.tsx`, with the `.page` cross-fade in `app.css`.
- A bespoke card → page morph in Settings > Plugins.
- Reduced motion is already wired (`MotionConfig reducedMotion="user"` and the router).
- The polish went to a few areas only. Animation classes per feature: plugins 31, chat 28, code 26, music 15, but tasks 4, documents 5, files 2, calendar 1.

**Goal:** one motion language, defined once and used by every page. Chats ↔ Inbox is the quality bar.

| Movement | Rule |
|---|---|
| Switching places (rail, tabs) | Only the content column moves. The rail, tab bar and side panels never fade or re-mount. The same transition on every page. |
| Going deeper and back (list → detail, card → page) | Direction-aware push and pop on phone and upright tablet. Back reverses it. A shared-element morph where it helps (a row or card becomes the page, as in Plugins). Edge swipe-back on touch is a nice-to-have. |
| Switching inside a page (List/Board, Month/Week/Day, Job/Git, Settings sections, filters, project) | A short cross-fade of the content. The Segmented indicator slides. No height jump. |
| Overlays | Sheets slide up over a fading backdrop and can be dragged down to close. Dialogs fade and scale from 0.98. Menus and popovers fade, moving 4 px from their anchor. All of them animate out too, never vanish. |
| Lists | Added items (task, notification, message, file) fade and slide in. Removed ones (done, dismissed, deleted) collapse out. Reordering animates (layout/FLIP). Completing a task: the check, then the row collapses. |
| Loading | No blank or white frames. Keep the old content while a filter or project change loads (`placeholderData`). Skeletons shaped like the real content, only after ~150 ms. Nothing jumps when data arrives. |
| Press and hover | The same feedback on every button and row. |

**Rules:**
- **Timing:** durations and easings come from one place (tokens plus `lib/motion.ts`). No one-off `duration-300`s.
- **Performance:** animate transform and opacity only, and keep 60 fps on a mid-range phone (test with 4× CPU throttling).
- **Reduced motion:** fades only.
- **Shared pieces:** every page uses the shared page, list-item and sheet components, and a test fails if a route doesn't.

**Review:** screenshots can't show motion, so record short videos (Playwright `recordVideo`) at 390×844 and 1440×900:
- the rail through every page
- list → detail → back for Chats, Docs, Code and Tasks on a phone
- More sheet open and close, a ⋯ menu and a dialog
- completing and deleting a task
- switching Calendar views
- Files folder navigation and a project switch

### Inventory (29 Nov, before this round)

How each part moved on `ui/xnav-followup` (#163), read from the code and checked in the browser.

| Area | Before | Now |
|---|---|---|
| Changing page (rail, tab bar, More, links) | View transition on `.page`: old fades out 90 ms, new rises 6 px in 180 ms. Shell still. | The same, through one `navMotion()` decision for every route; `router.test.ts` fails if a route is drawn outside AppLayout's page column. |
| Chats → a chat, Docs → a document, Code → a job, Runs → a run, Settings → a section (phone, upright tablet) | Chats → chat cross-faded like another page; within a page (`/code` → `/code/x`) nothing moved, the item cut in. Back: the same. | Push: the item slides in from the right over the list, which moves a third left and dims (280 ms, ease-in-out). Back (button or browser) pops the other way. The phone top bar slides with its page; the tab bar fades. |
| Another item beside its list (desktop, landscape tablet) | `.swap-in` 140 ms fade of the item area. | Unchanged. |
| Switches inside a page | Settings sections, chats, documents, Code jobs: `.swap-in`. Tasks List/Board, Code tabs, Calendar views, Files folders: cut. | `.swap-in` on Tasks List/Board and Code Job/Git/plugin tabs; the Calendar's view and date changes run as a view transition of the calendar and its title (below); another Files folder cross-fades its list. |
| Dialogs | `.sheet`: pop-in from 0.96 (desktop), slide up (phone), out the same. `{x && <Dialog>}` dialogs used `<Lingering>`, except the documents tidy dialog. | Desktop dialogs grow from 0.98. Tidy dialog and the diagram viewer animate out too. |
| Menus, popovers, selects | `.pop`: fade + scale from 0.96 at the anchor's origin. | Also move 4 px out of the side of their button (`data-side`). |
| More sheet, sheets with detents, drawers, toasts | Slide/rise in and out (240/150 ms). | Unchanged; durations from the tokens. |
| Lists | Only music queue/playlists (AnimatePresence) and chat messages (`.msg-in`) animated. Tasks, notifications, files: rows appeared and vanished; a completed task jumped to Finished. | `MotionList`: new rows fade and rise in, leaving rows fade while the rest close up (FLIP transforms, `popLayout`), moved rows glide. Tasks (buckets, Finished), Notifications, Files. A completed task shows its check first, then leaves. |
| Loading | `placeholderData` on automations, calendar, code jobs, git, plugins, search, stats, usage. Activity, chat list search, Files folders, focus sessions, recent documents, memories, notifications and runs blanked while refetching. | `keepPreviousData` on those eight too. |
| Press and hover | Hover backgrounds everywhere, spelled per component; press feedback only on the tab bar's + and the Calendar's +. | `press` (scale 0.96 while pressed, colours with the same timing) on Button, rail, tab bar, Segmented, ⋯ buttons, page-header actions and every square icon button; `press-row` (hover and pressed background) on 150 list rows and menu items. |
| Timing | 9 different durations and 4 easings in classes and CSS, `duration-75…500` in 17 files. | Tokens (below); the scale lint rejects new one-offs. |
| Reduced motion | Page transitions, sheets, menus, drawers and toasts cut with no animation. | Fades only: the same surfaces fade; nothing slides, grows or sweeps. `motion` components keep opacity, drop movement (`MotionConfig reducedMotion="user"`). |

Animation class counts per feature, for the record: chat 148, code 120, plugins 85, sketch 52, music 45, documents 38, island 24, appearance 21, home 19 … tasks 13, files 11, calendar 5.

### Decisions (implementation notes)

- **Tokens.** `styles/app.css :root`: `--motion-fast 140`, `base 200`, `slow 300`, `meter 500`, `in 180`, `out 130`, `enter 240`, `leave 150`, `page-out 90`, `page-in 180`, `page-delay 60`, `push 280`, `morph 420` (ms); `--ease-out` (0.16, 1, 0.3, 1), `--ease-in`, `--ease-in-out`. Tailwind's default transition uses `fast` + `ease-out`. `lib/motion.ts` mirrors them (`duration`, `ease`) for `motion`. `scripts/lint-scale.mjs` rejects `duration-N`, `ease-[…]` and millisecond durations in CSS; ambient loops of a second or more (shimmer, gradient drift) may stay.
- **Page transitions.** `app/pageTransition.ts navMotion(from, to, stacked)` returns `fade` (another page), `push`/`pop` (deeper into or back out of the same page below 1024 px; `/c/:id` counts as inside Chats), or `none` (same depth, a filter, or a wide screen where the list stays). `router.tsx` asks React Router for the view transition unless it's `none` or a dialog is open, and a router subscriber writes `html[data-nav]`, so browser Back slides the right way. `html[data-sliding]` exists only while a push/pop runs and gives the page and top bar a background (they have none, and the picture underneath showed through).
- **Why view transitions and not `motion` for pages:** the shell never re-mounts and the outgoing page needs no extra React tree; the browser snapshots it. Browsers without them simply change page.
- **Lists.** `components/ui/MotionList.tsx` (`MotionList`, `MotionItem`, `MotionLi`). `popLayout` takes a leaving row out of the flow at once so the others move by transform, never by height. The list is keyed by what it shows when all of it changes (a Files folder, once its data has arrived), so that is one cross-fade, not every row leaving.
- **Calendar (after Artem's review, 30 Nov).**
  - **Why it snapped:** the first version faded the new view in after FullCalendar had swapped it (`crossFade`, opacity 0.35 → 1). The old view vanished in the same frame, and the ease-out did most of the fade in two or three frames. It read as a snap at every size, with normal and reduced motion alike.
  - **Now:** `features/calendar/viewMotion.ts moveCalendar()` makes each change inside one view transition:
    1. the browser keeps the old view's picture;
    2. FullCalendar switches;
    3. the new range's events load (`settled`, 400 ms at most);
    4. only then is the new picture taken.
  - **Moves:**
    - Month → Week → Day zooms in (new 0.98 → 1, old → 1.02, fading), and back zooms out.
    - ‹ › and Today slide 2 rem from the side the days come from.
    - Agenda, and a day already shown, cross-fade.
    - The title's dates cross-fade with the grid; the page, top bar and tab bar hold still.
  - **Switch control:** the shared `Segmented`, whose highlight slides.
  - **Reduced motion:** the same transitions, as plain cross-fades.
  - **Data:** the calendar's due tasks keep the last range while the next loads.
  - **Tests:** `viewMotion.test.ts` fails if a FullCalendar move skips `moveCalendar`; `e2e/tests/motion.spec.ts` checks in a browser that the animations run.
  - **Videos and frames:** `C:\Users\drift\xnav-motion\calendar-v2\`.
- **Running chats (after Artem's review, 30 Nov; branch ui/motion-perf).** Switching to a chat whose agent was working stuttered every time.
  - **Measured** in Edge at 1440×900, with long-animation-frame entries, rAF frame gaps, CPU profiles and a CDP trace:
    - the whole history's markdown and highlighting was drawn synchronously in the frame the transition began;
    - the run's event stream replayed every event as a synchronous render;
    - a streaming answer was re-parsed whole for every token;
    - for the chat, the view-transition snapshot froze the page until the new one was drawn.
  - **Now:**
    - The chat opens with its last 6 messages; the rest follow after the entrance, 8 at a time, in interruptible transitions.
    - A virtualized chat starts at the end, with an overscan of 1 during the entrance.
    - Message lists and run timelines render at low priority (`useDeferredValue`).
    - The run store notifies once per animation frame.
    - A streaming answer is parsed block by block (`components/ui/markdownBlocks.ts`).
    - Timers wait out the entrance (`lib/viewTransitions.ts`).
    - A chat keeps the page transition, as in #164 (a first version skipped it for chats: a hard cut that only looked fast, Artem 30 Nov). The chat route has a loader (`prepareChat`): its conversation, messages, the Chats panel's list and its running turn's steps are in the cache before the page changes (300 ms at most), and a running answer starts from the text the server keeps, so the transition's new picture is the finished chat; nothing arrives in pieces after it. Beside the Chats panel, another chat is a page transition too (cross-fade and rise), not the item fade.
    - The page group no longer morphs between two page boxes; that stretched the new page over the Chats panel. (Replaced below: the old page then sat in the new page's box and jumped.)
- **Page transitions hold still (Artem, 30 Nov, after #166; branch fix/transition-jump).** "It jumps around left to right"; on a phone, "on the wrong height and loses its glass"; the Tasks search "completely squished".
  - **Causes:**
    - `page` was one view-transition group for both pages, with #166's morph turned off. So the old page's picture was drawn in the new page's box: Inbox → chat leapt 280 px right (the Chats panel's width) and 56 px up. On a phone, the Chats list jumped 48 px up (the top bar's height).
    - A push or pop filled the page and the top bar with an opaque `--bg` (`html[data-sliding]`), so the background and the glass were gone for the slide.
    - `.page` always had a `view-transition-name`. That makes it a backdrop root, so frosted glass inside the page area (the chat panel, cards) blurred nothing, transition or not.
  - **Now:**
    - `html[data-vt-nav]` is set by the startViewTransition wrapper in `app/router.tsx`: `old` while the old pictures are taken, then `new`. The names exist only then.
    - The page and top bar you leave are named `page-old` and `topbar-old`, so each picture stays in its own box. A fade moves nothing sideways.
    - A push or pop moves both pages edge to edge (old to −100%, new from 100%), with no overlap, so no fill is needed. The bar area (top bar ↔ a chat's header) cross-fades in place, and the tab bar fades.
    - The chat panel has pictures of its own (`chat-panel-old` and `chat-panel`). The glass blur is put back on them, and they move with their page on the group's `translate`.
    - Easing: exits ease out (they eased in).
    - Tasks: the search field is at least 10rem and has a row of its own on a phone, like the other pages' search.
  - **Guards:**
    - `e2e/tests/pageMotion.ts` reads the pictures' positions in every frame.
    - `running-chat.perf.spec.ts` fails if the page you leave jumps or anything moves back and forth.
    - `mobile-transition.spec.ts`, on a striped background, fails if the bar area is filled, if the chat panel is not frosted mid-slide or when still, or if a filter row's field is under 120 px at 390 px.
  - **Scripts:** `.local-env/tmp/jump/` (`probe.mjs`, `midframe.mjs`, `squish.mjs`, `sheet.py`).
  - **Guard:** `e2e/tests/running-chat.perf.spec.ts`, in the `perf` project, which runs last and alone.
  - **Scripts:** `.local-env/tmp/mperf/` (`seed-running.mjs`, `measure.mjs`, `bench.sh`, `ab.sh`, `profile.mjs`, `trace.mjs`).
- **Tab switches read as one motion, and the phone's tab bar slides (Artem, 30 Nov, after #172; branch ui/tab-fluid).** Artem: desktop tab switches were "still too fast … jittery and not fluid", and the phone's tab bar "just disappears" when a chat opens.
  - **Measured** (1440×900, Edge, from pointerdown to the first moving frame):
    - main took 73–180 ms at 1× before anything moved;
    - 12–24 ms of that was React Router waiting two passes of effects before starting the transition;
    - a first visit also waited for the page's code (54–182 ms);
    - then the new page was drawn in 5 ms slices while the screen was frozen;
    - the fade itself was 90 ms out and 180 ms in, with a dip to the background between them.
  - **Now:**
    - The router starts the transition in the same task and draws the new page in one go inside it: `flushSync` on `RouterProvider`, and on every navigation that animates.
    - The rail and the phone's tab bar start loading an item's code as the pointer or finger reaches it (`app/warmPages.ts`). Warming every place while idle was tried and dropped: running page modules and adding their styles under a page in use broke a form's select (`voice.spec`, 2 runs in 9 in the CI container).
    - A first version made the old page fade out over 160 ms and the new one fade in over 260 ms from 40 ms, on a strong ease-out. Artem measured its frames: progress jumped 0 → 0.44 in one frame, and the background flashed through both half-transparent pages (+30 % brightness for about 3 frames).
    - Now a fade is one cross-fade of the whole window. The root's old picture stays still underneath, and the new one fades in over it (300 ms, sine in-out `--ease-fade`, no rise). Both pictures hold the background, so every frame is exactly the two windows mixed: the background never shows through.
    - What is the same in both (the rail, the background) mixes with itself and stays still. What changes (the page, the rail's current place, the Chats panel coming or going) fades where it is, so nothing can jump sideways (#172).
    - No page, top bar or chat panel is named in a fade, so none is a backdrop root and the glass stays frosted in the pictures.
    - A phone's push or pop keeps its named pages and bars, as before.
    - Tried on the way:
      - the page's two pictures added (`plus-lighter`) in one pair, the old one moved back to its box by a measured `translate`. Visually the same, but without a GPU it cost every frame: the running-chat entrance's longest frame went from 33 to 50 ms in the CI container and 100 ms on GitHub's runner;
      - `:only-child` on the tab bar's pictures made Chrome's renderer crash when a script read the style of one that wasn't there, so `html[data-vt-dock]` (`app/pagePictures.ts`) says whether it leaves or comes back.
    - Measured on the screencast (`fadecheck.py`):
      - the largest change between frames 16–20 ms apart is 0.09–0.12 at 1× (0.10–0.14 at 4×, with one switch at 0.19);
      - the middle half of the change takes 101–111 ms;
      - 15–16 frames show it;
      - luminance stays within 0.1 level of the two pages' at 1× and 0.7 at 4× (main: +14 to +19).
    - A 2 px blur on the old page was tried and dropped: without a GPU (the CI container) it made the frames of a switch 50 ms instead of 33.
    - The tab bar stays still between pages that both have it. When a chat opens, it slides down off its edge with the push (280 ms, ease-in-out); on Back it slides up again. Any route without a tab bar does the same.
  - **Left:** a page's own render (30–100 ms at 1×) still happens while the transition is frozen. Keeping visited pages mounted (React `Activity`) would remove it, but it changes every page's lifecycle and is not done here.
  - **Guards:**
    - `e2e/tests/tab-switch.perf.spec.ts`, at 2× CPU: from press to first moving frame, at most 300 ms for a page visited before and 800 ms for a first visit; the fade must run in at least 10 frames.
    - The same spec at 1×, with the pictures' opacities and blending sampled per frame:
      - the two pages together cover the page on every frame (1 ± 0.03);
      - the change is at most 0.15 per 16.7 ms;
      - its middle half takes 90 ms or more, and it is visible for at least 200 ms (12 frames at 60 Hz).
      - It fails on main and on the first version.
    - `mobile-transition.spec.ts`: the tab bar has at least 4 frames on its way out and on its way back, and moves only one way.
  - **Scripts:** `.local-env/tmp/tabfluid/` (`tabs.mjs`, `dock.mjs`, `record.mjs`, `trace-tab.mjs`, `prof-tab.mjs`). Proof: `C:\Users\drift\anemo-shots\tabfluid\`.
- **Press.** `press` / `press-row` utilities; a codemod applied them where a class string had `hover:bg-surface-hover`.
- **Not done:** edge swipe-back on touch (a nice-to-have); a shared-element morph for list → detail beyond Plugins; skeleton screens (the existing `DelayedLoading` shows text after a delay); a 4× CPU throttling measurement. Chat messages keep `.msg-in`, music keeps its own `Reorder`.

**Videos** (Playwright `recordVideo`, `C:\Users\drift\xnav-motion\`, script `.local-env/tmp/xnav/record.mjs`): `rail-1440`, `tabs-390`, `push-chats-390`, `push-docs-390`, `push-code-390`, `push-tasks-390`, `more-sheet-390`, `menu-1440`, `menu-390`, `dialog-1440`, `dialog-390`, `tasks-complete-delete-1440`, `tasks-complete-delete-390`, `calendar-views-1440`, `calendar-views-390`, `files-1440`, `files-390`.

## 4. From the last review
- Tablet-landscape Home lost the "Needs you" card in the #163 screenshot. Check it still shows when something needs you.

## 1b. One shared project scope (added 29 Nov, Artem)
Every page's project chip (Chats, Tasks, Docs, Calendar, Code, Inbox, Home, Files) is the same setting, "All projects" included. Picking it anywhere sets it everywhere; it is saved per device in localStorage and synced across tabs; a new chat gets the selected project.

Implementation: `app/projectStore.ts` keeps one `scope` (key `anemo-project`, version 2; the per-page choices of spec 28 are dropped, so the app starts at All projects again), and a `storage` listener rehydrates it when another tab changes it. Code jobs carry only their repository's folder name, so a job belongs to the Anemo project with that name or slug (`features/code/projectScope.ts`); Code's own repository filter is renamed "All repositories". The Inbox filters what has a project (overdue tasks, running Code jobs); notifications, chats waiting for an event and automation runs carry no project and always show.
