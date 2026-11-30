import { expect, type Page, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * Switching rail tabs on a desktop (Artem, 30 Nov: "still too fast, it looks jittery and not
 * fluid"). Two things made it feel like that: a stretch with nothing moving between the click
 * and the fade (the page's code arriving on a first visit; React Router waiting for its effects
 * before starting the transition; the new page drawn in slices while the screen was frozen), and
 * a fade too short to read as one motion. This holds both: the wait from the press to the first
 * moving frame, and a fade that runs in enough frames.
 *
 * In the `perf` project (last, alone), the CPU 2x slower. A shared runner can stall once in a
 * while, so of each switch's rounds the best counts; a real regression makes them all slow.
 */

signOutAfterEach()

const CPU_SLOWDOWN = 2
/**
 * Press → first moving frame, for a page visited before (the best of the rounds). On the dev VM
 * at 2x: 116-258 ms (main before this: 153-285). Doubled for a shared runner it would still be
 * over the 100-150 ms where a click feels answered at 1x, so the limit is 300.
 */
const PRESS_TO_MOTION_MS = 300
/**
 * A first visit also loads the page's code (from the pointer reaching the rail item, warmPages.ts)
 * and draws code that has never run: 300-555 ms at 2x on the dev VM (main before this: 375-541).
 * The limit leaves room for a slower runner and catches a first visit that waits for something
 * more (data, a loader) before anything moves.
 */
const FIRST_VISIT_MS = 800
/** The fade is 300 ms: at 60 frames a second, 18; fewer than 10 is a cut or a stalled fade. */
const MIN_FADE_FRAMES = 10

type Switch = { ran: boolean; wait: number; frames: number }

async function railSwitch(page: Page, href: string): Promise<Switch> {
  await page.evaluate(() => {
    const w = window as unknown as { tab: { press: number | null; stamps: number[]; ready: number | null; end: number | null } }
    w.tab = { press: null, stamps: [], ready: null, end: null }
    addEventListener('pointerdown', () => { w.tab.press ??= performance.now() }, { capture: true, once: true })
    const t0 = performance.now()
    const loop = (t: number) => {
      w.tab.stamps.push(t)
      if (t - t0 < 4000 && (w.tab.end === null || t < w.tab.end + 40)) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  await page.getByRole('navigation', { name: 'Places' }).locator(`a[href^="${href}"]`).first().click()
  await expect(page).toHaveURL(new RegExp(href))
  await page.waitForFunction(() => (window as unknown as { tab: { end: number | null } }).tab.end !== null, undefined, { timeout: 5_000 }).catch(() => undefined)
  await page.waitForTimeout(100)
  return page.evaluate(() => {
    const { press, stamps, ready, end } = (window as unknown as { tab: { press: number | null; stamps: number[]; ready: number | null; end: number | null } }).tab
    if (press === null || ready === null || end === null) return { ran: false, wait: 0, frames: 0 }
    const first = stamps.find((t) => t > ready) ?? ready
    return { ran: true, wait: Math.round(first - press), frames: stamps.filter((t) => t > ready && t <= end).length }
  })
}

test('switching rail tabs: the fade starts soon after the press and runs smoothly (CPU 2x slower)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CPU throttling needs Chromium (CDP)')
  test.setTimeout(180_000)
  // The page transition's start and end.
  await page.addInitScript(() => {
    const start = document.startViewTransition?.bind(document)
    if (!start) return
    document.startViewTransition = ((arg?: ViewTransitionUpdateCallback) => {
      const transition = start(arg)
      const w = window as unknown as { tab?: { ready: number | null; end: number | null } }
      const tab = w.tab
      if (tab && tab.ready === null) {
        void transition.ready.then(() => { tab.ready = performance.now() }, () => {})
        void transition.finished.then(() => { tab.end = performance.now() })
      }
      return transition
    }) as typeof document.startViewTransition
  })
  await login(page)
  await page.goto('/home')
  await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible()
  // As in use: the app has been open a moment.
  await page.waitForTimeout(3000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
  const tour = ['/notifications', '/tasks', '/calendar', '/home']
  const runs: Record<string, Switch[]> = {}
  try {
    // The first round is each page's first visit.
    for (let round = 0; round < 3; round++) {
      for (const href of tour) {
        await page.waitForTimeout(600)
        ;(runs[href] ??= []).push(await railSwitch(page, href))
      }
    }
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  }
  const told = Object.entries(runs).map(([href, rs]) => `${href}: ${rs.map((r) => (r.ran ? `${r.wait} ms/${r.frames}f` : 'none')).join(', ')}`).join(' | ')
  test.info().annotations.push({ type: 'press → motion (ms) / fade frames', description: told })
  console.log(`tab switches, press → first moving frame / frames of the fade: ${told}`)
  for (const [href, rs] of Object.entries(runs)) {
    for (const r of rs) expect(r.ran, `${href}: the page changed without its fade: ${told}`).toBe(true)
    expect(Math.max(...rs.map((r) => r.frames)), `${href}: frames of the fade: ${told}`).toBeGreaterThanOrEqual(MIN_FADE_FRAMES)
    // Visited before (rounds 2 and 3): the best of them.
    expect(Math.min(...rs.slice(1).map((r) => r.wait)), `${href}: press → first moving frame: ${told}`).toBeLessThanOrEqual(PRESS_TO_MOTION_MS)
    // The first visit (Home was the first page of the session, so not its first).
    if (href !== '/home') expect(rs[0].wait, `${href}, first visit: press → first moving frame: ${told}`).toBeLessThanOrEqual(FIRST_VISIT_MS)
  }
})
