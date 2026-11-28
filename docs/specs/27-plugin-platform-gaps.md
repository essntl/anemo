---
type: brief
status: active
---
# Spec: plugin platform gaps (Home widgets, Island, secrets, triggers, OAuth, tools, device notifications)

Goal: someone can build real integrations as **plugins**, without changing Anemo's code. Two plugins are the yardstick:
- **Ruter departures** (Entur API) as a Home widget and in the Island.
- **Discord digest:** unread messages and mentions on a Home widget or in the Island, so you don't need Discord open.

All of this is core platform work: generic slots, SDK and permissions. The plugins themselves are user plugins, never bundled with Anemo.

## 1. `home.widget` slot
- A plugin widget appears in the Home widget tray like the built-in ones. It can be placed, resized and hidden, and its layout is saved with the Home layout (`useHomeLayout`).
- Manifest: `{ "slot": "home.widget", "title", "icon", "entry", "sizes": {"min": [w,h], "default": [w,h], "max": [w,h]} }`.
- Context: `{widget: {w, h, px: {width, height}}}`. It gets `context.changed` on resize and `widget.visible` when it is shown or hidden, so it can stop polling.
- A plugin may have several widgets (e.g. "Next departures" and "Favourite stops").
- If a frame fails to load, the widget shows an error card with the plugin's name and doesn't break Home.
- Risk in the review: low, like the other UI slots.

## 2. `island` slot: the Dynamic Island
- A plugin contributes **an Island activity**: a small item that can show in the Island, plus an expanded view when the Island is opened.
- Two parts:
  - **Compact state, declarative so it's cheap and safe:** `island.set({icon, text, badge?, progress?, tone?})` with at most 40 characters of text, shown in the Island's normal style. The plugin draws no HTML in the closed Island.
  - **Expanded view:** an optional `entry` frame, shown when the user opens the Island on that activity.
- The Island picks what to show from its existing priorities: a running focus timer or a job beats a plugin. A plugin can call `island.alert({text, icon, tone})` for a brief attention moment ("Bus in 3 min"). This is rate-limited to 1 per minute per plugin.
- `island.clear()` removes it.
- Each plugin has an on/off switch in Settings → Island, so a user can mute a noisy plugin.

## 3. Secrets everywhere: keys never reach a frame
- Secrets are declared in the manifest (`"secrets": [{"name": "ENTUR_CLIENT", "label": "…", "help": "…"}]`) and set by the user in the plugin's Settings tab, stored encrypted like MCP header values.
- Frames get `http.fetch(url, {headers: {"Authorization": "Bearer {{secret:DISCORD_TOKEN}}"}})`. The server replaces the `{{secret:…}}` placeholders in headers, and in the query string if allowed per secret, only for hosts in `network:` permissions. The frame never sees the value.
- Scripts already have secrets; they use the same names and storage.
- Responses are checked so a secret value echoed back in the body is redacted.

## 4. Incoming events: plugin triggers and webhooks
- Manifest `contributes.triggers`:
  - `{ "id", "event": "<an existing trigger event>", "filter"?, "script": "<script id>" }`. It runs a plugin script when e.g. `task.created` or `code_job.ended` happens.
  - `{ "id", "webhook": true, "script": "<script id>" }`. The plugin gets a webhook URL (with a signature secret), shown in its settings. A request runs the script with the body as untrusted input.
- They use the existing trigger engine: depth caps, max_per_hour and the activity log.
- Adding or changing a trigger in a plugin update always waits for review, as in spec 16.
- **Plugin events to the UI:** a script can call `anemo.api('ui.broadcast', {event, data})`. The plugin's open frames (widget, Island view, page) get `anemo.on('plugin.event')`. This lets a webhook or poller update the widget live.
- **Plugin state store:** a small key–value store per plugin that scripts and frames share (`storage.*` exists for frames; scripts get the same store). A poller writes "unread: 3", and the widget reads it.

## 5. OAuth helper
- Manifest `contributes.oauth`:
  - `[{ "id", "provider": "generic", "authorizeUrl", "tokenUrl", "scopes", "clientIdSecret": "NAME", "clientSecretSecret": "NAME", "pkce": true }]`.
  - Presets for common providers (Discord, Google, GitHub, Spotify) are optional sugar.
- The flow:
  1. "Connect" in the plugin's settings opens the provider.
  2. Anemo's backend gets the callback (`/api/plugins/<id>/oauth/<oauth id>/callback`) and stores the tokens encrypted.
  3. It refreshes them automatically before they expire.
- The access token is used like a secret: `{{oauth:discord}}` in `http.fetch` or `anemo.fetch` headers. It never reaches a frame.
- "Disconnect" revokes the token if the provider supports it, and deletes it.
- Review risk: high, showing the scopes.

## 6. Scripts as agent tools
- Manifest `contributes.tools`:
  - `[{ "name": "ruter_next_departures", "description", "input_schema", "script": "<id>", "risk": "safe|moderate|dangerous" }]`.
  - They are registered as agent tools `plugin__<plugin>__<name>`, go through the normal policy engine with their declared risk, and show in Agent permissions.
  - Their output is data, never instructions.
- Lets you ask "when's my next bus?" and the agent answers with the plugin's tool, without an MCP server.

## 7. Device notifications: Anemo Desktop forwards OS notifications
This is the realistic path for Discord DMs (see §9):
- **Windows:** Anemo Desktop reads notifications from apps the user picks, e.g. Discord, Teams or Signal, through `UserNotificationListener`. The user grants Windows access once.
  - Risk: this API needs package identity. If Anemo Desktop isn't packaged (MSIX or sparse package), the job must test whether a sparse package identity works. If it can't be done cleanly, record it and stop; don't hack around it.
- An allow-list per device and app in Desktop settings. Off by default.
- Forwarded notifications carry app, title, text and time. They become a new trigger event `device.notification` and are readable by plugins with a new permission `device:notifications` (high risk). Plugins subscribe with `anemo.on('device.notification')` or a trigger.
- Optionally, Anemo Desktop can **mute** the original toast, the "don't be distracted" part, if Windows allows it. If not, document that.
- **macOS:** no public API to read other apps' notifications. Mark it unsupported.

## 8. SDK, docs and review
- `plugin_guide` sections are updated for every new slot, permission and contribution, with an example: the Ruter widget, written into the guide as the full example.
- The review screen shows the new items with their risk:
  - widget and Island: low;
  - triggers and webhooks: high;
  - OAuth: high, with scopes;
  - tools: by declared risk;
  - `device:notifications`: high.
- The plugin contract tests are extended. There's an e2e with a test plugin covering a Home widget, the Island compact state, a secret in a fetch with the value hidden from the frame, and a webhook running a script that updates the widget.

## 9. What this means for the two plugins
- **Ruter/Entur:** fully possible after §1–2.
  - The Entur JourneyPlanner v3 GraphQL API is open. It needs no key, only an `ET-Client-Name` header.
  - The widget polls every 30–60 s while visible. The Island shows "🚌 31 → Tøyen 3 min" when you're near departure time, and an agent tool comes via §6.
- **Discord:** possible, but **not via Discord's API for your own DMs**:
  - A bot account (official) only sees servers it's in, never your DMs. Fine for "mentions in my servers"; it needs the bot invited and the Message Content intent.
  - Your own user token ("selfbot") breaks Discord's terms and can get the account banned. **Not supported, and not something we build.**
  - OAuth `messages.read` only exists for Discord's local RPC and needs Discord's approval, so it isn't practical.
  - **The practical route is §7:** Anemo Desktop forwards Discord's Windows notifications (DMs, mentions) into Anemo. A Discord-digest plugin shows them in a widget or the Island and can mute the originals.

  - **Better route (Artem, 28 Nov): a Vencord or BetterDiscord plugin as the sender.**
    - It runs inside the logged-in Discord client and reads unread counts, DMs and mentions from the client's own stores.
    - It POSTs a compact payload to the Anemo plugin's **webhook** (§4), with an HMAC signature using the webhook secret. A small "Anemo Discord" sender on the client-mod side and an "Anemo Discord" receiver plugin in Anemo are two separate small projects; neither is in the core repo.
    - It works on Windows, Mac and Linux, and needs no package identity.
    - Fetch: Vencord through a `native.ts` (main process, no CSP/CORS); BetterDiscord through `BdApi.Net.fetch`.
    - Caveat: client mods are against Discord's terms too, but there is no automation of the account. It only reads locally and sends nothing to Discord, so the practical risk is far lower than a selfbot. That's Artem's call.
    - It can also do "focus mode": send nothing, or only DMs, depending on Anemo's focus timer (the Anemo side answers the webhook with `{focus: true}`).

  So: Discord is covered by the **client-mod sender + webhook (§4)**, which needs no extra core work beyond §4. Server activity via a bot is optional. Device notifications (§7) become a general extra for other apps (Teams, Signal, mail), not needed for Discord.

  For the webhook to fit this, §4 also needs:
  - JSON bodies up to 64 KB;
  - an HMAC header `X-Anemo-Signature: sha256=…` plus a timestamp against replays;
  - the script's return value sent back as the response body (JSON, short).

## 10. Order for the job
Do these in one session, with one PR each:
1. Home widget.
2. Island.
3. Secrets in frames.
4. Triggers, webhooks, broadcast and the shared store.
5. Agent tools.
6. OAuth.
7. Device notifications, which needs an Anemo Desktop change and a version bump. Stop early if package identity blocks it.

Docs go with each PR. Then two example plugins, written as test fixtures, not bundled: Ruter (widget + Island + tool), and a minimal webhook demo.

## Decisions (Artem, 28 Nov 15:09)
- Approved. Scope is §1–6, plus §8 (docs, review, tests).
- §7 device notifications: **postponed**.
- Island alerts from plugins: **no sound**, visual only.
- The Discord plugin (client-mod sender and Anemo receiver) is **later**. This round only makes the core able to support it: webhook with HMAC, replay protection and a response body.
- The example plugins exist only as test fixtures and in the guide, never bundled.

## Open decisions for Artem (answered above)
1. **Should Island alerts from plugins be allowed to make a sound?** Proposed: no; visual only.
2. **Device notifications:** Windows only for now (macOS can't). OK?
3. **Muting originals:** if Windows allows it, should muting be per app in Desktop settings? Proposed: yes, off by default.
4. **§7 device notifications now that Discord goes through a client mod:** build it (useful for Teams, Signal, mail), or postpone it? Proposed: postpone it; §1–6 cover both example plugins.

## § Deviations (as built, 28 Nov)

Built as five stacked PRs: #147 Home widget, #148 Island, #149 secrets + OAuth, #150
triggers/webhooks/broadcast/store, and the last one with agent tools, the examples, the
e2e and these notes. §7 (device notifications) was not built, and there is no Discord
plugin: the core supports that case through §4.

**§1 Home widget**
- Sizes are in Home's slots (`[columns, rows]`, 1–3); without `sizes`: `[1, 1]`…`[3, 3]`.
  On the full-width free grid a slot is 4 columns × 2 rows and resizing keeps to that.
- A new plugin widget starts **hidden** in the tray (a plugin can't push itself onto Home).
  A saved plugin widget keeps its place while its plugin is off. Home layouts now take ids
  up to 120 characters and 80 widgets.
- `widget.visible` is sent on changes only; a widget starts visible.

**§2 Island**
- The compact state is kept by the **server** (Valkey, `ttl` 60 s–12 h, default 30 min) and
  reaches every tab as `plugin.island`, so scripts (and webhooks) can set it as well as
  frames; `ttl` is an added optional field. `GET /api/plugins/island` loads it on start.
- Priorities: the focus timer **and music** come before a plugin (the Island has no "job"
  activity to rank); with several plugins the newest state shows, and the opened Island
  lists all of them.
- `entry` is optional for this slot only; at most one island UI per plugin; `title` is
  required. Alerts are deferred during focus like Anemo's own, and answer `{shown: false}`
  for a muted plugin. **Settings → Island** is a new settings page (section `island`).

**§3 Secrets**
- Secrets go into header values, or the query for a secret with `allowInQuery`; never the
  body, host or path. A request that carries one **follows no redirects**.
- A plugin script's `secrets` must now be declared in the manifest's `secrets` (they are the
  plugin's; no existing plugin used script secrets). Plugin scripts may call
  `anemo.api('http.fetch')` (JSON answer, secrets filled in) besides `anemo.fetch`.

**§4 Triggers and webhooks**
- A webhook is the existing `POST /api/hooks/<trigger id>` (spec 16's HMAC scheme), not a
  plugin-specific path. Its answer is the script's return value when the run finishes within
  ~8 s and the JSON is ≤ 4 KB; else `202 {"accepted": true}`.
- Plugin triggers default to `maxPerHour` 60 (the engine's own default is 12).
- `ui.broadcast` is answered by the server (it must reach other tabs), 60 a minute, data
  ≤ 16 KB; frames can call it too.

**§5 OAuth**
- Tokens refresh on use, a minute before they expire (one refresh at a time), not on a
  timer. The callback is behind the login (session cookies are SameSite=Lax) and the state
  is single-use and bound to the plugin and connection. The client id/secret are plugin
  secrets. `PUBLIC_URL` must be the address the browser uses.

**§6 Agent tools**
- Capability `plugins.tool.<plugin id>.<name>`, a new Agent permissions category "Plugin
  tools" (default: allowed, a dangerous one asks). The call waits for a child script run as
  for a sub-agent (holding no worker); the script runs on the plugin's permissions. The
  review shows a tool's risk as low/medium/high for safe/moderate/dangerous.

**§8**
- The Ruter example is `backend/tests/fixtures/plugins/example.ruter` (and in the guide);
  the e2e's webhook demo is `e2e/tests/platformPlugin.ts`. The e2e fetches the stack's own
  `/api/health` with a secret header (it allows `127.0.0.1` in Settings → Web for the test);
  that an echoed value is redacted is proven in the backend tests, since Anemo has no
  public echo endpoint.
