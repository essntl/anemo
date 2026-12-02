# Power: what costs battery in Anemo, the rules, and how to measure

Anemo runs all day: in a browser tab or an installed app window on a laptop, in the
browser extension, in Anemo Desktop (the tray app) and on phones. Round 5 (spec 33,
phase 1) started from a measurement: with frosted glass and the animated Aurora
background, the GPU of Artem's laptop (Intel Arc B390, 3120×2080 at 120 Hz) sat at about
75 %, and the battery drained. This page says why, what the rules are now, and how to
check a change.

## What costs power in a browser app

1. **A blur over something that moves.** `backdrop-filter: blur()` makes the browser read
   everything behind the element and blur it. If nothing behind changes, Chrome can keep
   the result. If something behind moves (an animated background), the blur is redone
   every frame, for every blurred panel: at 120 Hz and 3120×2080 that is several
   full-screen blurs 120 times a second.
2. **A CSS `filter` on a full-screen layer that changes.** Same story: `filter: blur()` on
   the animated background layer was redone every frame. The old gradient layer was also
   3.2× the window's area (`inset: -40%`) and rotated and scaled every frame.
3. **Endless animations.** Each one keeps the compositor (and often the main thread)
   producing frames. One that changes `background-position`, `width`, a colour or a
   shadow repaints every frame; `transform` and `opacity` are done by the compositor alone.
4. **Waking up for nothing.** A 15 s poll, a 1-minute alarm, a 5 s timer: each wake-up
   takes the CPU out of its deep sleep states. Many small wake-ups cost more than their
   work suggests.

## The rules

**Look**
- Glass is **tinted, without blur**, by default (Settings > Appearance > Frosted glass >
  "Blur (uses more power)" is off). The panels are more opaque instead (96–82 %).
- Blur is drawn only with the Blur switch on **and** power mode Full: `html[data-blur='on']`.
  Without it a single rule (`styles/appearance.css`) removes every `backdrop-filter`,
  including the Tailwind `backdrop-blur-*` of dialog overlays.
- **Never put a CSS `filter` on a full-screen layer that changes.** The background blur is
  drawn into a canvas once (pictures: `BlurredStill.tsx`), or inside the gradient's own
  canvas. A playing video or animated picture isn't blurred at all; its still frame is.

**Power mode** (`power_mode`, Settings > Appearance > Power use; `features/appearance/power.ts`)
- Auto: Saver on battery, Full when plugged in (`navigator.getBattery()` and its
  `chargingchange` event). Where the Battery API is missing: Full with a mouse, Saver on
  touch devices. Saver / Full: always that.
- It shows as `html[data-power='saver'|'full']`; TypeScript uses `usePowerMode()`,
  `useDecorationMoves()` and `slower(ms)`.
- Saver turns off: blur, the moving background (a still frame), animated pictures and
  videos (their still frame), decorative endless animations; background refreshes wait
  4× longer.

**The animated background** (`GradientCanvas.tsx`, `gradientDraw.ts`)
- A canvas of about 160 px on its longest side, stretched by CSS (smooth upscaling makes
  it soft for free). Redrawn from a timer at 15 fps (24 for the "fast" speed), never
  every animation frame. A still frame is one draw and no timer.
- It stands still: with reduced motion; on phones unless "Animate on phones too"; in
  Saver; in a hidden tab; after 30 s with the window unfocused; after 2 min without
  input (`motion.ts`, `useAttended`). It goes on from the same point.

**Endless animations**
1. Only while what it shows is active (render it only then).
2. Only `transform` and `opacity` (`.shimmer` now fades its opacity).
3. In Saver and with reduced motion, decorative ones stop; "working" indicators keep
   their cheapest form: spinners and the unknown-length sweep step 4 times a second
   (`styles/app.css`, the Saver block).

**Wake-ups**
- No new polling in the browser: use the event stream (`useAppEvents`, `/api/events`).
  Devices and the Claude runner's status were 15 s polls; they are events now, with a
  5-minute fallback. TanStack Query doesn't refetch in a hidden tab (keep
  `refetchIntervalInBackground` off).
- A remaining `refetchInterval` is written as `() => slower(ms)`.
- Browser extension: the 1-minute heartbeat alarm runs only while the event stream is
  down (the WebSocket and its ping keep the service worker alive while connected); panel
  timers run only while the panel is shown.
- Anemo Desktop: the updater sleeps until its next check (at most 10 min; it looked at the
  clock every 5 s); ping and offer share one 30 s loop (were 20 s and 30 s); the file
  transfer sweeper runs only while a transfer is open; on battery the tray refresh
  waits a minute.
- Android: no wake locks and no polling; the device socket lives only inside the voice
  foreground service (the microphone), with a 20 s ping. Nothing changed in round 5.

**Guarded by** `e2e/tests/power.spec.ts`: in Saver no endless animation runs and the
background canvas isn't redrawn for 3 s; in Full it is redrawn at most ~16 times a
second; with Blur off no element has a computed `backdrop-filter`.

## How to measure

**Windows GPU use** (PowerShell, while the app is open and nothing else runs):

```powershell
Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -SampleInterval 1 -MaxSamples 30 |
  ForEach-Object { ($_.CounterSamples | Measure-Object CookedValue -Sum).Sum } |
  Measure-Object -Average -Maximum
```

Measure on battery (Auto = Saver) and plugged in (Full), with and without the Blur switch,
over the same page, for 30 s each, without touching the mouse (the background stops after
2 minutes without input, so measure inside that).

**Chrome DevTools** > More tools > Rendering:
- *Frame Rendering Stats*: GPU memory and frame rate; an idle page should drop to 0 fps
  in Saver.
- *Paint flashing*: green flashes over something that shouldn't change means a repaint
  each frame (the old shimmer flashed constantly).
- Performance panel: record 5 s of the idle page; look at the frames and "GPU" track.

**Numbers** (to be filled in by Artem's assistant after the deploy):

| Setup (laptop, Aurora + glass, Home) | Before (round 4) | After |
| --- | --- | --- |
| On battery, Auto (Saver) | about 75 % | |
| Plugged in, Full, Blur off | about 75 % | |
| Plugged in, Full, Blur on | about 75 % | |

Target: under 10 % on battery.
