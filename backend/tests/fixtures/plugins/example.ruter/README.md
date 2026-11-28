# Ruter departures (example)

An example plugin for Anemo's plugin platform (docs/specs/27-plugin-platform-gaps.md). It is a
test fixture and the authoring guide's full example: it is never bundled or installed by default.

- **Home widget** “Next departures”: polls Entur's JourneyPlanner every 45 s while it can be seen.
- **Island**: “31 → Tøyen 3 min” while a departure is near, a brief alert when it's 3 minutes away.
- **Agent tool** `plugin__example_ruter__next_departures`: “when's my next bus?”.

Set your client name (Entur's `ET-Client-Name`, e.g. `yourname-anemo`) under *Keys and accounts*
on the plugin's Settings tab, and your stop below it.
