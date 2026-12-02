# Spec 34 · Capture anything in two seconds (round 5, §5.1)

Part of spec 33 (phase 5). Approved with it on 30 Nov 2026.

## What and why

Today a task is added only from the Tasks page's one-line box (or its dialog). On a phone
that is two taps and a page away; Ctrl+K can't add anything; another app can't share into
Anemo. Capture is the first step of the daily loop, so it has to be instant, everywhere,
and work without the model.

## The one syntax

The existing quick add reads what is at the **end** of the text, so "Read Friday Night
Lights" stays a title. Capture keeps that rule and reads more:

| Part | Typed | Example |
|---|---|---|
| day | today, tomorrow, a weekday, `next week`, `in 3 days`, `12.12`, `2026-12-12` | `… fri` |
| time | `14:00`, `9:30`, `9am`, `2pm` | `… tomorrow 14:00` |
| length | `~45m`, `~1h`, `~1h30m` | `… ~45m` |
| repeat | `every day/week/month/weekday`, `every monday` | `… every monday` |
| project | `+name` (a project whose name starts so) | `… +thesis` |
| tags | `#tag` | `… #errands` |
| priority | `!low` `!medium` `!high` (or `!1` `!2` `!3`) | `… !high` |
| reminder | `remind 15m`, `remind 1h` | `… remind 15m` |

The same words in Ukrainian and Russian (сьогодні/завтра/пт, `через 3 дні`, `кожного понеділка`;
сегодня/завтра/пт, `через 3 дня`, `каждый понедельник`) and Norwegian bokmål (i dag, i morgen,
fre, `om 3 dager`, `hver mandag`). A hint under the box shows the syntax. Each recognised part
shows as a chip; removing a chip leaves that text in the title.

## Where

- **A capture sheet**, one component: a dialog on desktop and tablet, a bottom sheet on phones.
  - Enter saves.
  - A switch chooses a task (default), an event or a line on today's daily note.
  - Ctrl+Enter (and an "Ask Anemo" button) opens a new chat with the text instead.
- **Opening it:**
  - its own shortcut, `N` (not in a text field);
  - Ctrl+K, which gets the actions "New task…" and "Capture…" (with what was typed);
  - on a phone: the app icon's shortcuts, the share target, Ctrl+K and Save… on messages
    (not the ＋ tab: see the decision below);
  - on desktop and tablet, a "Capture" button on the rail, above Search. Tablets have no
    `N` key and no ＋ tab.
- **Decision (Artem, 2 Dec 2026): the phone's ＋ tab starts a new chat again,** as it did
  before this feature (the same destination, `/`, and the same page transition). Capture
  stays reachable everywhere else: `N`, Ctrl+K, the rail's Capture button, the app icon's
  shortcuts, the share target and Save… on messages.
- **PWA:**
  - `shortcuts` (long-press the icon): New task, Capture, Today, New chat;
  - a `share_target` (GET) for text and links. It opens `/capture?…`, which opens the sheet
    filled in.

  Sharing files and images needs a POST share target handled by the service worker:
  that is in §5.9.
- **Save from chat:** every message gets "Make a task" and "Add to daily note" (with the
  selected text when there is a selection). They open the sheet filled in, so it can be
  changed before saving.

## Not in this slice (and why)

- **"Sort later" with the background model's suggestions** (Inbox → To sort) and the
  **Anemo Desktop hotkey**: they come after the planning work (5.3) adds estimates and
  do-dates, which the suggestions fill in. They stay specced in spec 33 §5.1.
- **A task's length (`~45m`):** an event's length, and since 5.3 (spec 36) a task's
  estimate.

## Data

No new tables. A task is created through `POST /api/tasks`: due date and time, priority,
tags, repeat, reminder and project. An event goes through `POST /api/calendar/events`. A
daily-note line uses the daily note's own `addNote` change.

## Tests

- **Unit:** the parser in all four languages, and the chips.
- **Component:** the sheet saves a task, an event and a note, and Ctrl+Enter hands the text
  to a new chat.
- **e2e:** shortcut → type → Enter → the task is on the Tasks page (under 2 s, no model
  call).
