import { useEffect } from 'react'

/**
 * Pages' code before they are opened (Artem, 30 Nov: tab switches felt jittery). A page's code
 * arrives the first time it is opened (router.tsx `page()`); until then the click waits for it
 * with nothing moving: 70-170 ms on the dev VM, more on a phone. The rail and the phone's tab
 * bar warm their places when the browser has nothing else to do, and an item as the pointer
 * reaches it. Only the code: the page itself is drawn when it is opened.
 *
 * router.tsx registers how (it knows the routes); this module knows nothing of the router,
 * so the rail can use it without importing the router.
 */
let warmer: (path: string) => void = () => {}

/** How a path's page code is loaded (router.tsx). */
export function setPageWarmer(fn: (path: string) => void): void {
  warmer = fn
}

/** Loads the code of the page at `path` (an address; its query is ignored) if it isn't yet. */
export function warmPage(path: string): void {
  warmer(path.split(/[?#]/)[0])
}

const idle = (fn: () => void) =>
  typeof window.requestIdleCallback === 'function' ? window.requestIdleCallback(fn, { timeout: 4000 }) : window.setTimeout(fn, 200)

/** Warms these pages one at a time while the browser is idle, starting a moment after the app has shown. */
export function useWarmPages(paths: string[]): void {
  const key = paths.join(' ')
  useEffect(() => {
    let cancelled = false
    const queue = key ? key.split(' ') : []
    const next = () => {
      if (cancelled) return
      const path = queue.shift()
      if (!path) return
      warmPage(path)
      idle(next)
    }
    const start = window.setTimeout(() => idle(next), 1500)
    return () => {
      cancelled = true
      window.clearTimeout(start)
    }
  }, [key])
}
