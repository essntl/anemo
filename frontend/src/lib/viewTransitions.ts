/*
 * Which view transition (a page change, a calendar switch), or a page's own entrance (a
 * chat's), is running, so heavy work can wait for it (spec 30 §3, running-chat performance).
 * Work done in the frames of an entrance (a long chat's markdown, a burst of streamed events)
 * makes it stutter. Such work asks `afterTransitions()` and starts once the animation is over.
 *
 * app/router.tsx wraps document.startViewTransition and reports every transition here; a page
 * that animates its own entrance reports it with holdFor().
 */

let running: Promise<unknown>[] = []

/** Notes a started view transition (app/router.tsx); forgotten once it has finished. */
export function trackTransition(transition: ViewTransition) {
  holdFor(transition.finished)
}

/**
 * Notes another entrance animating until `done` (a page that makes its own entrance, a chat:
 * app/pageTransition.ts entersOnItsOwn), so heavy work waits for it the same way.
 */
export function holdFor(done: Promise<unknown>) {
  const settled = done.catch(() => undefined)
  running.push(settled)
  void settled.then(() => {
    running = running.filter((p) => p !== settled)
  })
}

/** Whether a view transition (or a page's own entrance) is animating now. */
export function transitionRunning(): boolean {
  return running.length > 0
}

/**
 * Resolves once no view transition is running (at once when none is), then waits one more
 * task, so the first frame after the animation is not the one that does the work.
 */
export async function afterTransitions(): Promise<void> {
  while (running.length > 0) await Promise.all(running)
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}
