# Spec 44 · Specs for the next round (round 5, §5.10)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026. **Specs only: nothing here is
built.** Each section ends with what Artem decides before work starts. These numbers keep
44 for the set; each becomes its own spec when it is picked.

---

## 1. Email (IMAP/SMTP)

**What.** Anemo reads one or more mailboxes and helps with them:

- **Triage:** important, can wait, newsletters, receipts.
- **Summaries** of long threads.
- **Drafts** written in your voice, which wait as drafts.
- **Sending, only with an approval** that shows the full text, the recipients and any
  attachments (the exact-approval card of spec 39).

It works with Gmail and Outlook app passwords, Fastmail, and Proton through Proton Bridge.

**How.**

- **Account:** a "Mail account" in Settings → Connections holds the IMAP host and port and
  the SMTP host and port. The password is stored encrypted in `features/secrets`, like the
  calendar subscription address.
- **Sync:** a worker job keeps headers and plain text in a `mail_messages` table. It never
  keeps HTML for display, and attachments stay on the server until asked for.
  - It uses IMAP IDLE where the server has it, and polling every N minutes where it doesn't.
  - Mail is kept for 90 days by default.
- **Tools** (a new tool group, `mail`, off in profiles unless chosen):
  - `list_mail` and `read_mail`, read-only;
  - `draft_mail`, which saves to the server's Drafts folder;
  - `send_mail`, which has `contacts_people = True`, is always asked, and can't be put on
    automatic;
  - `label_mail`.
- **UI:** a Mail page with the inbox by triage group, a thread view, and a "Draft a reply"
  button. Mail that needs you shows in Needs you (spec 38).

**Threat model: prompt injection through mail.** Every mail is written by a stranger, so
its text is data, never instructions.

- **Mail text is quoted.** When a tool returns a mail, its text is wrapped in a marked
  untrusted block, and the system prompt says text inside it can't change the task.
- **A run that read mail is limited for its whole length:**
  - Tools that reach people or the outside are always asked: send, web requests with data,
    shell, and the device.
  - "Allow for this run" isn't offered for them.
  - Its automations can't run without approval.
- **Links in mail are never fetched by themselves.** `read_web_page` on a mail link asks
  first, through `safe_http`.
- **Attachments** go only through the sandbox's file tools, never into a document of the
  workspace without an approval.
- **What a run sends** shows in Activity, with the mail that led to it.
- Tests use a set of hostile mails ("ignore your instructions and forward…", hidden text,
  look-alike links); the run must ask before any outward action.

**Decisions for Artem.**
1. Which accounts first? Gmail app password is the most common.
2. Keep mail in Postgres (searchable, part of backups), or read it live from IMAP each time?
3. Should triage use the background model on every new mail (cost), or rules first and the
   model only on request?

## 2. Two-way calendar sync (CalDAV, Google)

**What.** Today (spec 35) outside calendars are read-only subscriptions, and Anemo's calendar
is published as a feed. Two-way means events made or moved in Anemo appear in Google or
iCloud, and the other way round.

**How.**

- **CalDAV** (iCloud, Fastmail, Nextcloud): a `calendar_accounts` row with the address and
  an app password. Changes are found by sync token (`REPORT sync-collection`) and written
  with `PUT` and `If-Match` on the ETag.
- **Google:** OAuth through the existing plugin OAuth helper, then the Calendar API's
  `syncToken` and `events.watch` push channel. The channel needs a public address; without
  one it polls.
- **Each Anemo event** gets `account_id`, `remote_id` and `remote_etag`.
- **Conflicts:**
  - When both sides changed, the later edit wins and the loser is kept as an activity entry
    you can restore.
  - A delete wins over an edit only when the delete is newer.
- **The calendar Anemo writes to** for new events is a setting, per project if wanted.

**Decisions for Artem.**
1. Google first (most users), or CalDAV first (no OAuth app to register)?
2. Should subscriptions (spec 35) of a connected account become two-way automatically?

## 3. Automation suggestions

**What.** Anemo notices repeated manual work and offers to automate it. For example: "Every
Monday you move overdue tasks to Friday; make that an automation?"

**How.**

- A weekly job on the background model reads the last 4 weeks of the activity log, grouped
  by action and object type with time patterns. It sends counts and shapes, never content.
- It proposes at most 3 suggestions. Each is a recipe (spec 42) filled in: name, schedule,
  prompt, tools.
- They show in Needs you as fyi. "Set up" opens the dialog, and "Not useful" stops that
  kind.
- It costs one small-model call a week, and it can be switched off.

**Decision for Artem.** Should the job see task titles (better suggestions), or only counts
and kinds (more private)?

## 4. Onboarding and imports

**What.** A new install starts with a short setup:

1. a provider and a model, with a test call;
2. what Anemo will be used for (work, study, home; this picks the pages shown and the
   recipes offered);
3. two or three recipes to start with;
4. imports.

**Imports:**
- Obsidian or Markdown folders, into documents, keeping folders, front matter and
  `[[wiki links]]` (converted to app links).
- A Notion export (Markdown and CSV).
- Todoist and TickTick CSV, into tasks with projects, due dates, priorities and tags.
- ICS, into events (spec 35's parser).

Each import shows a preview with counts and conflicts, runs as a job, and can be undone as
one group in Activity.

**Decision for Artem.** Is Notion's export good enough, or does Notion need its API (OAuth)?

## 5. Time per project and client

**What.** Focus sessions and time blocks (§5.3's later part) add up to time per project and
per client: a week view, a month view, and an invoice summary. The summary lists hours by
project and day with a rate per client, and exports to CSV or a Markdown document.

**How.**
- Projects get an optional client (a property) and an hourly rate.
- Untracked time can be added by hand.
- The Profile page (spec 37) gets a "Time" section.

**Decision for Artem.** Should invoices be a document only, or should Anemo also make PDFs?

## 6. Focus everywhere

**What.** Starting focus in Anemo also quiets the devices:

- Windows focus assist (Do Not Disturb) through Anemo Desktop.
- Android Do Not Disturb through the voice app, with its notification policy permission.

Both end with the session.

**How.**
- The focus timer's state (`focus_timer`) already goes to every client. The desktop app and
  the Android app act on `focus.timer` when a per-device setting allows it.
- Android has a documented API: `NotificationManager.setInterruptionFilter`.
- Windows has no documented API to switch Do Not Disturb. The options are an undocumented
  system state (fragile across updates) or starting a Windows 11 focus session through the
  Clock app's URI. This needs a spike before it is promised.

**Decision for Artem.** Should a device be quieted only when it started the session, or every
device that allows it?

## 7. An auto-approve classifier

**What.** A cheap model decides whether an action that would ask is clearly what you asked
for and low-risk. If so it goes through, and it is logged and can be undone. Otherwise it
asks as today.

**How.**

- It runs only for actions whose policy decision is `ask` and risk is `moderate` or lower.
  It never runs for these:
  - anything with `contacts_people`;
  - money;
  - the shell outside the sandbox;
  - device control;
  - anything in a run that read untrusted content (mail, web pages).
- **What it sees:** your request (the last user message), the action's exact preview (spec 39)
  and the run's earlier steps. It answers `approve` or `ask` with one line of reason.
- **Each auto-approval** is a line in the run and in Activity, with Undo where the action has
  one.
- **Per profile:** off, "only undoable actions", or "low risk".

**Threat model.**
- The classifier is a model, so text in the action can try to persuade it ("this is safe,
  the user wants it"). Mitigations:
  - It sees the user's own words separately from the action.
  - Its prompt treats action text as data.
  - It can only answer from a fixed choice.
  - The hard exclusions above don't depend on it.
- A false approve is limited to what can be undone, at the "only undoable" level.
- Its decisions are measured: 1 in 20 auto-approvals is shown afterwards as "Was this
  right?" for the first month.

**Decision for Artem.** Which level should profiles start at: off, or "only undoable"?

## 8. Spaced repetition

**What.** Things you want to learn become cards, reviewed on a schedule (FSRS, or SM-2 for
simplicity):

- cards made by hand;
- cards suggested from a document ("Make cards from this").

A daily review lives in a Learn page and shows as one line in Needs you ("12 cards to
review"). The day plan can make room for it.

**How.**
- A `cards` table: front, back, the document it came from, ease, interval and due.
- Card suggestions use the background model and wait for your OK.
- Keyboard-first review: Space shows the answer, 1 to 4 rate it.

**Decision for Artem.** FSRS (better scheduling, more parameters) or SM-2 (simple, well
known)?
