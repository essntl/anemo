/**
 * A page's code before it is opened (Artem, 30 Nov: tab switches felt jittery). A page's code
 * arrives the first time it is opened (router.tsx `page()`); until then the click waits for it
 * with nothing moving: 50-180 ms on the dev VM, more on a phone. The rail and the phone's tab
 * bar start loading an item's code as the pointer (or finger) reaches it, before the click.
 *
 * Only then, not while the browser is idle: loading a page's code runs its modules and adds
 * their styles to the document, which must not happen under a page the user is working in
 * (warming every place in the background broke a form's select in e2e/tests/voice.spec.ts).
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

/** Start on intent, including keyboard navigation. No speculative idle downloads. */
export function warmOnIntent(to: string) {
  const warm = () => warmPage(to)
  return { onFocus: warm, onPointerEnter: warm, onPointerDown: warm }
}
