# Spec 37 · The Profile page (round 5, §5.3b)

Added by Artem on 2 Dec 2026 to spec 33's phase 5, between 5.3 and 5.4. Approved in its
brief (round-5 progress file); this is what was built.

## What and why

Stats (an overview and a Days view) and Settings → Profile were three places for one
thing: you and how your days go. They are now one page, **/profile**, opened from the
avatar menu ("Profile").

## The page

- **Header:** a big avatar, a rounded square with the cards' corners (`rounded-card`), and
  your display name, nothing under it. On a wide screen (`lg`, from 1024 px) the avatar is
  208 px (240 px from 1280 px) and takes the left column, with the name, the chips and the
  six tiles beside it; on a phone it is 80 px (96 px on a tablet), beside the name, and the
  chips and the tiles come on rows of their own. The avatar opens a menu: *Change picture*
  (the existing cropper) and, with one, *Remove picture*; pointing at it shows a camera over
  it. The name is the page's heading (h1: 24 px, 38 px on a wide screen) and turns into a
  field on a click: Enter or leaving it saves, Esc cancels, empty means your login name. The
  project chip and the range (Week, Month, 6 months, Custom) sit at the right of the name, on
  a row of their own below `lg`. The top bar has no title (no second "Profile" above the
  name); the browser tab says "Profile · Anemo".
- **Six tiles:** Focused (sessions and the focus streak in its sub line), Daily average,
  Tasks done, Planning streak, Days planned, Plan done (done of planned; "Done vs. planned"
  wrapped in a narrow tile). Three columns, two on a phone; no label wraps at any width. The
  plan tiles follow the range: `/api/stats` has a `plans` block (days planned, planned, done,
  current and longest planning streak; `day_plan/history.range_plans`).
- **Sections:** Focus per day | Top tasks; Day plans (the month grid) | When you focus +
  Sessions; Last 6 months (the heatmap); Weeks (planned vs. done, focus, the summary) at the
  bottom. With a project chosen, Day plans says they belong to no project. Weeks lists the
  weeks of the month up to the current one, never a future week as zeros (the server stops
  at this week: `day_plan/history.month`).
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
- **Focus off, in full (Artem, 2 Dec 2026):** gone are the Focused and Daily average tiles
  (and the focus streak with them), Focus per day, Top tasks by focus, When you focus,
  Sessions, Last 6 months, the Weeks table's focus column, the focus time in the day cells'
  labels, and "Start focusing" (with the empty card's text that mentions focus). What is left
  closes up without holes: four tiles in two columns at every width (two rows beside the
  avatar on a wide screen), and Day plans beside Weeks (one column below `lg`).

## Motion and fit

Only the existing system: the page transition; the Day plans month arrows use the
calendar's month slide (`moveCalendar`, the new month waits for its data); a new range or
project keeps the old numbers, faded, until the new ones are there (no jump); reduced motion
and the power mode apply through the tokens. The range, the custom dates and the month are
in the address, and the page's scroll is remembered (`usePageScrollMemory`), so going back
restores them. 360 px phones: one column, two-column tiles, day cells at least 40 px, no
sideways scroll (checked at 360, 390, 820, 1920 and 2560 px; /profile is in the phone
sweep). **Wide screens:** the page's column is `PageBody width="wide"`: the normal 960 px, and
1320 px in windows from 1536 px (`--content-wide-max`), so 1080p and 1440p use the room
beside the avatar while an ultrawide doesn't stretch the charts thin.

## Tests

`tests/api/test_stats.py` (the plans of a range); `tests/api/test_day_plan.py` (no future
weeks); `ProfilePage.test.tsx` (tiles, the name as the heading and the tab's title, the
square avatar, the name edited in place, the avatar menu, the range from the address, every
focus part with Focus off, empty with and without Focus); `router.test.ts` (the redirects);
`e2e/tests/profile.spec.ts` (with Focus off at 360, 820 and 2560 px: the parts gone, two
columns of tiles, nothing wider than the window); updated Launcher, navigation, router and
focus e2e tests. The page's text is in English, Ukrainian and Russian, the app's UI
languages (no Norwegian UI text: Artem, 2 Dec 2026).

## Screenshots

`docs/specs/37-profile-page/` (the follow-up round of 2 Dec 2026): phone (360, 390), tablet
(820), 1080p and 1440p, light and dark; the whole page at 360 px and at 1080p; and with Focus
off (`*-focus-off`) at 360 px, on a tablet and at 1080p.
