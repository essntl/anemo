# Spec 35 · Your real calendar: subscriptions and a published feed (round 5, §5.2)

Part of spec 33 (phase 5), approved with it on 30 Nov 2026.

## What and why

Most of a person's day is in calendars Anemo can't see: work (Google, Outlook/Teams), a
partner's iCloud, a school timetable. Without them the Day plan schedules over meetings
and "Needs you" can't warn about clashes. The other way round, the phone's own calendar
and widgets can't show Anemo's events.

## What it does

- **Subscribe** to any ICS/webcal address (Calendar → ⋯ → Calendars).
  - Each subscription has a name, a colour, a project, "counts as busy" and a refresh
    interval (15 min to a day, 30 min by default).
- **Fetching**, in the worker:
  - The scheduler queues due subscriptions; the job fetches through `safe_http` (a LAN
    address is refused, as for web fetches).
  - It asks with `If-None-Match` / `If-Modified-Since`. An unchanged calendar costs one
    request and no writes.
  - Failures back off: twice the interval for each failure in a row, at most a day. The
    error shows in the dialog.
- **Mirroring:**
  - Events are `calendar_events` with `source = "calendar-sub"` and
    `external_key = "sub:<subscription>:<UID>"`. They take the subscription's colour and
    project.
  - Repeating events keep their rule. EXDATE becomes a cancelled occurrence and
    RECURRENCE-ID a changed one (`event_exceptions`, rebuilt on each fetch).
  - Events gone from the feed are removed; cancelled ones are skipped.
  - Time zones: IANA names, the common Windows names (Outlook, Teams), all-day dates, UTC
    and floating times (in the calendar's X-WR-TIMEZONE).
- **Read-only:** changing or deleting a subscribed event answers 409 `event_subscribed`,
  for the app and for the agent's tools alike. The event dialog says where to change it.
- **Publish:** a private address (`/api/public/calendar/<token>.ics`) with Anemo's own
  events (not the subscribed ones).
  - Only a hash of the token is stored, so the address is shown once, when it is made.
  - A new address replaces the old one; "Stop publishing" ends it.
  - The address is built from the browser's origin, so it works behind a proxy that ends
    TLS.

## Later (spec 33)

- The Day plan's scheduler reads busy time from subscriptions marked "counts as busy" (§5.3).
- Two-way sync (CalDAV, Google) is §5.10.
- Time blocks in the published feed come with §5.3.

## UI

- **The Calendars dialog** (Calendar → ⋯) lists subscriptions with their host, event
  count, last update or error, "Counts as busy", Refresh and Remove.
  - Below the list is the form to subscribe; below that, Publish.
  - A dialog on desktop and tablet, a bottom sheet on phones.
- **Subscribed events** have their calendar's colour and no source badge (it said
  "calendar-sub" over the title); they open read-only.

## Data

- Migration 0096: `calendar_subscriptions`. The address is encrypted through the secrets
  store (a Google secret address is a credential); only the host is kept in clear.
- `calendar_feeds`: the token's hash.

## Tests

- **Unit:**
  - the ICS reader: Google's feed, VALARM inside an event, folded lines, escaped text,
    Windows zones, all-day, DURATION, EXDATE, RECURRENCE-ID, CANCELLED;
  - the writer, round-tripped.
- **API:**
  - subscribe, fetch, mirror, the conditional request, an event removed from the feed;
  - read-only (409), removing the subscription, backoff with the error;
  - only http(s)/webcal addresses;
  - the published feed without a login, replacing and stopping it.
- **Component:** the dialog lists, subscribes and shows the new address.
- **e2e:** publish, then fetch the address without a login. Subscribing needs an outside
  server, which the test stack doesn't have: the API tests cover it with a fake one.

## Screenshots

The Calendars dialog on phone, tablet and desktop, light and dark:
`docs/specs/35-calendar-subscriptions/calendars-*.webp`.
