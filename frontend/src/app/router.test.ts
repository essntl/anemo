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
    expect(appCss).toMatch(/\.page\s*\{\s*view-transition-name:\s*page;/)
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
      await router.navigate('/stats')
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
      await router.navigate('/stats')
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

  it('a tab or a filter of the same page stays still', async () => {
    await router.navigate('/stats')
    let transition: boolean | undefined
    const stop = router.subscribe((_state, opts) => {
      transition = Boolean(opts.viewTransitionOpts)
    })
    try {
      await router.navigate('/stats?range=week')
      expect(transition).toBe(false)
    } finally {
      stop()
    }
  })
})
