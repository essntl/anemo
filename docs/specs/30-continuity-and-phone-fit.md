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

## 3. From the last review
- Tablet-landscape Home lost the "Needs you" card in the #163 screenshot. Check it still shows when something needs you.

## 1b. One shared project scope (added 29 Nov, Artem)
Every page's project chip (Chats, Tasks, Docs, Calendar, Code, Inbox, Home, Files) is the same setting, "All projects" included. Picking it anywhere sets it everywhere; it is saved per device in localStorage and synced across tabs; a new chat gets the selected project.

Implementation: `app/projectStore.ts` keeps one `scope` (key `anemo-project`, version 2; the per-page choices of spec 28 are dropped, so the app starts at All projects again), and a `storage` listener rehydrates it when another tab changes it. Code jobs carry only their repository's folder name, so a job belongs to the Anemo project with that name or slug (`features/code/projectScope.ts`); Code's own repository filter is renamed "All repositories". The Inbox filters what has a project (overdue tasks, running Code jobs); notifications, chats waiting for an event and automation runs carry no project and always show.
