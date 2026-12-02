# Spec 37 · The Profile page (round 5, §5.3b)

Added by Artem on 2 Dec 2026 to spec 33's phase 5, between 5.3 and 5.4. Approved in its
brief (round-5 progress file); this is what was built.

## What and why

Stats (an overview and a Days view) and Settings → Profile were three places for one
thing: you and how your days go. They are now one page, **/profile**, opened from the
avatar menu ("Profile").

## The page

- **Header:** a big round avatar and your display name, nothing under it. The avatar opens
  a menu: *Change picture* (the existing cropper) and, with one, *Remove picture*. The name
  turns into a field on a click: Enter or leaving it saves, Esc cancels, empty means your
  login name. The project chip and the range (Week, Month, 6 months, Custom) sit at the right,
  on a row of their own on a phone. The top bar says "Profile".
- **Six tiles:** Focused (sessions and the focus streak in its sub line), Daily average,
  Tasks done, Planning streak, Days planned, Done vs. planned. The plan tiles follow the
  range: `/api/stats` has a `plans` block (days planned, planned, done, current and longest
  planning streak; `day_plan/history.range_plans`).
- **Sections:** Focus per day | Top tasks; Day plans (the month grid) | When you focus +
  Sessions; Last 6 months (the heatmap); Weeks (planned vs. done, focus, the summary) at the
  bottom. With a project chosen, Day plans says they belong to no project.
- **Empty:** "Start focusing" and "Plan your day".
- The word Stats, the Overview/Days switch, the Tasks completed, Projects and Agent activity
  sections are gone (Usage and cost has the agents' runs; Projects has each project's work).

## Addresses and menus

- `/stats` → `/profile`, `/stats?view=days` → `/profile#day-plans` (scrolled to Day plans),
  `/settings/profile` → `/profile` (redirects that replace the entry).
- The rail's and Home's avatar menus, the launcher tile (Profile, in "You"), Ctrl+K (Profile;
  "stats" still finds it), the Home widgets (This week, Day plan) and Focus's menu ("Your
  progress") lead here. Settings no longer lists Profile.
- The project chip works here (`SCOPED` in AppLayout).
- **Decision:** switching Focus off (Settings → Pages) used to hide Stats. Profile is where
  your name and picture are, so it stays; only its focus parts are left out.

## Motion and fit

Only the existing system: the page transition; the Day plans month arrows use the
calendar's month slide (`moveCalendar`, the new month waits for its data); a new range or
project keeps the old numbers, faded, until the new ones are there (no jump); reduced motion
and the power mode apply through the tokens. The range, the custom dates and the month are
in the address, and the page's scroll is remembered (`usePageScrollMemory`), so going back
restores them. 360 px phones: one column, two-column tiles, day cells at least 40 px, no
sideways scroll (checked at 360, 390, 900, 1440 and 2560 px; /profile is in the phone
sweep). Wide screens keep the normal content width.

## Tests

`tests/api/test_stats.py` (the plans of a range); `ProfilePage.test.tsx` (tiles, the name
edited in place, the avatar menu, the range from the address, Focus off, empty);
`router.test.ts` (the redirects); `e2e/tests/profile.spec.ts`; updated Launcher, navigation,
router and focus e2e tests. uk and ru text (the app has no Norwegian dictionary yet).

## Screenshots

`docs/specs/37-profile-page/`: phone (360, 390), desktop and 1440p, light and dark, and the
whole page at 360 px and on a desktop.
