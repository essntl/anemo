import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RouteObject } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppLayout } from './AppLayout'
import { router } from './router'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')
const layoutSource = read('src/app/AppLayout.tsx')
const appCss = read('src/styles/app.css')

/*
 * One page transition for every page (spec 30 §3). The transition belongs to the page column
 * AppLayout draws (`<main class="page">`, a view-transition-name in app.css), and the router
 * asks for it on each navigation (router.tsx). A page added outside AppLayout would change
 * with a jump and redraw the whole shell: these tests fail until it is moved under AppLayout
 * or listed below with the reason it stands alone.
 */
const STANDALONE: Record<string, string> = {
  '/login': 'before sign-in there is no shell',
  '/s/:token': 'a share link: a read-only copy, no shell',
  'browser/:conversationId': "the agent's browser in a window of its own, no shell",
}

/** Every route with an address, and whether it is drawn inside AppLayout. */
function walk(routes: RouteObject[], inShell = false, out: { path: string; inShell: boolean }[] = []) {
  for (const route of routes) {
    const shell = inShell || (route.element as { type?: unknown } | undefined)?.type === AppLayout
    if (route.path !== undefined || route.index) out.push({ path: route.path ?? '(index)', inShell: shell })
    if (route.children) walk(route.children, shell, out)
  }
  return out
}

describe('the shared page transition', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('every page is drawn in the page column, which has the transition', () => {
    expect(layoutSource).toMatch(/<main className="page[ "]/)
    expect(appCss).toMatch(/html\[data-vt-nav\]\[data-sliding\] \.page \{ view-transition-name: page; \}/)
    const routes = walk(router.routes)
    expect(routes.length).toBeGreaterThan(40)
    const outside = routes.filter((r) => !r.inShell && !(r.path in STANDALONE)).map((r) => r.path)
    expect(outside).toEqual([])
  })

  it('going to another page asks for the transition and says which way it moves', async () => {
    const seen: { transition: boolean; nav?: string }[] = []
    const stop = router.subscribe((_state, opts) => {
      seen.push({ transition: Boolean(opts.viewTransitionOpts), nav: document.documentElement.dataset.nav })
    })
    try {
      await router.navigate('/projects')
      await router.navigate('/profile')
      expect(seen.at(-1)).toEqual({ transition: true, nav: 'fade' })

      // A phone: a list and its item take turns on the screen, so the item is pushed in.
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 1023px') }))
      await router.navigate('/runs')
      await router.navigate('/runs/abc')
      expect(seen.at(-1)).toEqual({ transition: true, nav: 'push' })
      await router.navigate('/runs')
      expect(seen.at(-1)).toEqual({ transition: true, nav: 'pop' })
    } finally {
      stop()
    }
  })

  it('a chat from another page has the page transition (its data loaded first); on a phone it is pushed in', async () => {
    // Artem (30 Nov): skipping the transition for chats was a cut, not a fix. The chat route loads
    // its data before the page changes, so the transition's new picture is the finished chat.
    const chatRoute = (function find(routes: RouteObject[]): RouteObject | undefined {
      for (const r of routes) {
        if (r.path === 'c/:conversationId') return r
        const inner = r.children && find(r.children)
        if (inner) return inner
      }
    })(router.routes)
    expect(chatRoute?.loader).toBeTypeOf('function')
    const seen: { transition: boolean; nav?: string }[] = []
    const stop = router.subscribe((_state, opts) => {
      seen.push({ transition: Boolean(opts.viewTransitionOpts), nav: document.documentElement.dataset.nav })
    })
    try {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 404 }))
      await router.navigate('/profile')
      await router.navigate('/c/abc')
      expect(seen.at(-1)).toEqual({ transition: true, nav: 'fade' })
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('max-width: 1023px') }))
      await router.navigate('/chats')
      await router.navigate('/c/abc')
      expect(seen.at(-1)).toEqual({ transition: true, nav: 'push' })
    } finally {
      stop()
      vi.restoreAllMocks()
    }
  })

  it('starts the transition at once and draws the new page in one go inside it (flushSync)', async () => {
    // Artem (30 Nov): tab switches felt jittery. React Router's default waits for two passes of
    // effects before starting the transition, then draws the page in 5 ms slices while the
    // screen is frozen; with flushSync it does both at once (App.tsx passes ReactDOM.flushSync).
    const seen: { transition: boolean; flushSync: boolean }[] = []
    const stop = router.subscribe((_state, opts) => {
      seen.push({ transition: Boolean(opts.viewTransitionOpts), flushSync: Boolean(opts.flushSync) })
    })
    try {
      await router.navigate('/projects')
      await router.navigate('/profile')
      expect(seen.at(-1)).toEqual({ transition: true, flushSync: true })
      // Staying on the page: no transition, and React's usual (interruptible) update.
      await router.navigate('/profile?range=month')
      expect(seen.at(-1)).toEqual({ transition: false, flushSync: false })
    } finally {
      stop()
    }
  })

  it('a tab or a filter of the same page stays still', async () => {
    await router.navigate('/profile')
    let transition: boolean | undefined
    const stop = router.subscribe((_state, opts) => {
      transition = Boolean(opts.viewTransitionOpts)
    })
    try {
      await router.navigate('/profile?range=month')
      expect(transition).toBe(false)
    } finally {
      stop()
    }
  })

  it('names the page only while a navigation runs: one name in a cross-fade, the page you leave its own in a slide', async () => {
    // Artem (30 Nov): the old page jumped sideways (it was drawn in the new page's box), and
    // frosted glass in the page area blurred nothing (a name makes its element a backdrop root).
    // The wrapper (router.tsx) is installed when the module loads, so load it again with a
    // browser that has view transitions.
    const seen: (string | undefined)[] = []
    let finish!: () => void
    const finished = new Promise<void>((resolve) => (finish = resolve))
    const fake = vi.fn((update: () => unknown) => {
      seen.push(document.documentElement.dataset.vtNav) // when the old pictures are taken
      void Promise.resolve(update()).then(() => seen.push(document.documentElement.dataset.vtNav))
      return { finished, ready: Promise.resolve(), updateCallbackDone: Promise.resolve(), skipTransition: () => {} }
    })
    const before = document.startViewTransition
    document.startViewTransition = fake as unknown as typeof document.startViewTransition
    try {
      vi.resetModules()
      await import('./router')
      document.documentElement.dataset.nav = 'fade'
      document.startViewTransition(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toEqual(['old', 'new'])
      finish()
      await finished
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(document.documentElement.dataset.vtNav).toBeUndefined()
      // The calendar's switch is not a navigation: no names, the page changes at once.
      delete document.documentElement.dataset.nav
      seen.length = 0
      document.startViewTransition(() => undefined)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(seen).toEqual([undefined, undefined])
    } finally {
      document.startViewTransition = before
      delete document.documentElement.dataset.nav
    }
    // What the CSS does with it (Artem, 30 Nov, second pass): a fade cross-fades the whole window
    // (the old root picture still, the new one fading in over it: no flash of the background);
    // the page is named only in a phone's slide, where the page you leave has its own name.
    expect(appCss).toMatch(/html\[data-vt-nav\]\[data-sliding\] \.page \{ view-transition-name: page; \}/)
    expect(appCss).toMatch(/html\[data-vt-nav='old'\]\[data-sliding\] \.page \{ view-transition-name: page-old; \}/)
    expect(appCss).toMatch(/html\[data-vt-nav\]:not\(\[data-sliding\]\)::view-transition-old\(root\) \{ display: block; animation: none;/)
    expect(appCss).toMatch(/html\[data-vt-nav\]:not\(\[data-sliding\]\)::view-transition-new\(root\) \{ animation: fade-in /)
    expect(appCss).not.toMatch(/mix-blend-mode: plus-lighter/)
    expect(appCss).not.toMatch(/^\.page \{ view-transition-name/m)
  })
})

describe('Stats and Settings → Profile are the Profile page (spec 33 §5.3b)', () => {
  it('the old addresses land on /profile, the Days view at its day plans', async () => {
    await router.navigate('/stats')
    expect(router.state.location.pathname).toBe('/profile')
    await router.navigate('/stats?view=days')
    expect(router.state.location.pathname + router.state.location.hash).toBe('/profile#day-plans')
    await router.navigate('/settings/profile')
    expect(router.state.location.pathname).toBe('/profile')
  })
})
