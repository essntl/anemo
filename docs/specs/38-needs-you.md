# Spec 38 · Needs you: one place for what matters now (round 5, §5.4)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026. What was built, and what is
left.

## What and why

Needs you listed approvals, memory suggestions, failed automations and overdue tasks. What
matters before it goes wrong (a deadline the free time can't meet, a reply that is late, two
meetings at once) wasn't anywhere. The attention feed works it out by rules, with no model
calls, and shows it in the places that already exist.

## The feed (backend `features/attention`)

`signals.py` holds the rules; each returns signals with a stable key, a kind, a level
(`urgent`, `today`, `fyi`), a title, a reason (English, for agents) and `params` (the facts
the app writes its own text from), a link and the actions it takes (`open`, `snooze`,
`done`, `schedule`).

| Kind | Rule | Level |
|---|---|---|
| risk | open task due in the next 7 days whose estimate left (30 min without one, open subtasks added) is more than the free working time before its deadline (working hours from Settings → Day plan minus busy events, the past left out) | urgent when due today or tomorrow, else today |
| follow_up | a waiting task whose do-date (its follow-up day) has come | today |
| stale | priority 3, open, untouched for 7 days | fyi |
| conflict | busy timed events that overlap, today and tomorrow (a subscribed calendar set not busy doesn't count) | today |
| review | a Code job that ended in the last 3 days with a pull request | fyi |
| offline | a device seen this week but not for 6 hours | fyi |

`signals.register(provider)` adds a source: an async function of the session and now that
returns signals (for plugins and MCP servers; none is wired yet).

`GET /api/attention` returns the feed, most pressing first, without snoozed signals.
`POST /api/attention/snooze` (`key`, `until`, at most 30 days) and `POST /api/attention/done`
(finishes the task of a task signal, through the tasks service). Snoozes and pushes are kept
in `attention_marks` (migration 0098), pruned after 30 days.

## Where it shows

- **Needs you** (Home widget, the Inbox's top section): urgent signals first, today's after
  the decisions (approvals, questions, reviews), the fyi ones last; each with its icon, its
  level's colour and its reason in the app's language. In the Inbox: **Done** (task signals)
  and **Later** (until tomorrow 09:00) in place; every row opens where it is handled. On a
  phone they are one chip ("3 to look at").
- **The Island:** a signal that comes up while the app is open shows for a moment. Urgent at
  once; today's are deferrable, so a running focus session holds them ("3 things came in
  while you focused"); fyi ones only wait in Needs you.
- **Push:** the scheduler pushes each urgent signal once (as a reminder, the kind every
  destination takes, with high urgency), at most every 5 minutes. Others are not pushed.
- **The morning brief:** the planning run's prompt gets the feed ("Needs you: …").

## Not in this part

- Signals that depend on later items: events with prep (5.7), captures to sort, roll-over
  decisions (5.3's roll-over).
- A digest of the non-urgent ones (after quiet hours, by email or push); the Island hold
  covers the focus case.
- The `schedule` action has no button of its own yet (Open leads to the task); plugins and
  MCP servers can't register providers from outside Python yet.

## Tests

`tests/api/test_attention.py`: a deadline at risk against free time and a meeting, follow-
ups, stale tasks, clashes, an offline device, snooze and done through the API, urgent pushed
once, a provider and the brief's lines. Frontend: the order in `useNeedsYou.test.tsx`, the
Island alerts. e2e: `needs-you.spec.ts` (a follow-up in the Inbox; Later, Done).
