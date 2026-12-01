/**
 * A phone's push (app.css: the item slides in, the list slides away, the tab bar slides off)
 * keeps its whole path even though its first frames come late (Artem, 1 Dec: the tab bar's
 * slide was "squeezed" opening a chat).
 *
 * At its start the chat's picture is wholly off-screen, so the browser draws it only once it
 * begins to move. That first draw (the chat at the phone's pixel density) takes 100-140 ms on the
 * dev VM, while the push's 280 ms clock runs on: the next frame shown was a third of the way in,
 * and the tab bar had 3 frames between 10% and 90% of its way out. Moving the clock back after a
 * late frame came too late (that frame was already shown further on, and the slide stepped back).
 *
 * So the push waits for that draw, one frame in: its animations are paused at one frame's
 * progress (the chat's edge on screen, so it is drawn), and play on once a frame has come late
 * (the draw is done) or, when none does, after a few frames. The slide then starts from where
 * it is shown, over all its frames. A pop (back) has no such draw (the list was just on screen)
 * and isn't held; the desktop's cross-fade neither (app/router.tsx).
 */

/** A frame later than this (ms) was the draw. */
const LATE_MS = 40
/** One frame (ms): how far in the push waits. */
const FRAME_MS = 16.7
/** Frames to wait at most when no frame comes late. */
const MAX_FRAMES = 3
/** And never longer than this (ms), whatever the frames do. */
const MAX_WAIT_MS = 250

/** The part of an Animation this uses (lets the tests pass plain objects). */
export interface Held {
  currentTime: CSSNumberish | null
  pause(): void
  play(): void
}

/**
 * Holds `animations` one frame in, until the first late frame or `MAX_FRAMES` frames: call the
 * returned function with each frame's time (requestAnimationFrame's) and stop when it returns
 * false. `release` lets them go at once (the time limit).
 */
export function holdForFirstDraw(animations: Held[], start: number): { frame: (now: number) => boolean; release: () => void } {
  for (const a of animations) {
    a.pause()
    a.currentTime = FRAME_MS
  }
  let held = true
  let last = start
  let frames = 0
  const release = () => {
    if (!held) return
    held = false
    for (const a of animations) a.play()
  }
  return {
    frame: (now) => {
      if (!held) return false
      const gap = now - last
      last = now
      frames += 1
      if (gap > LATE_MS || frames >= MAX_FRAMES) release()
      return held
    },
    release,
  }
}

/**
 * Holds the running push's animations until the chat has been drawn (call once `ready` resolved).
 * Only those running: one something else has paused (a test's frame, the debugger) is left as it is.
 */
export function holdPushForFirstDraw(): void {
  const animations = document
    .getAnimations()
    .filter((a) => a.playState === 'running' && ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'))
  if (animations.length === 0) return
  const hold = holdForFirstDraw(animations, performance.now())
  const timer = window.setTimeout(hold.release, MAX_WAIT_MS)
  const step = (now: number) => {
    if (hold.frame(now)) requestAnimationFrame(step)
    else window.clearTimeout(timer)
  }
  requestAnimationFrame(step)
}
