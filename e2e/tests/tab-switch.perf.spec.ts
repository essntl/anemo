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
  const tour = ['/notifications', '/tasks', '/documents', '/home']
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

/*
 * The fade itself (Artem's second pass, 30 Nov): the pages' pictures sampled every frame. A
 * leaving page that fades out quickly on a strong ease-out, with the new one starting later,
 * left both half-transparent: the background flashed through (+30% brightness) and the change
 * read as a snap. Now the whole window cross-fades: the old picture of it still, the new one
 * fading in over it, both holding the background, over 300 ms on one gentle curve.
 *  - coverage: how much the two pictures cover together; 1 on every frame means no background
 *    flashing through (one over the other: new + old x (1 - new); added: old + new).
 *  - the change per 16.7 ms frame at most 0.15; its middle half (25% to 75%) over 90 ms or
 *    more; the change visible (2% to 98%) for at least 12 frames at 60 Hz, 200 ms (counted in
 *    time: a runner drawing fewer frames a second would otherwise fail a fade that is fine).
 */
const MAX_STEP = 0.15
const MIN_MIDDLE_MS = 90
const MIN_VISIBLE_MS = 12 * 16.7

type Fade = { ran: boolean; coverage: [number, number]; maxStep: number; middleMs: number; visibleMs: number; frames: number; pair: boolean }

async function fadeOf(page: Page, href: string): Promise<Fade> {
  await page.evaluate(() => {
    const html = document.documentElement
    const w = window as unknown as { fade: { t: number; o: number | null; n: number | null; pair: boolean; plus: boolean }[]; fadeRun: number }
    w.fade = []
    // One sampling at a time: an earlier one still looping stops.
    const run = (w.fadeRun = (w.fadeRun ?? 0) + 1)
    const t0 = performance.now()
    const opacity = (p: string) => Number(getComputedStyle(html, p).opacity)
    const tick = (t: number) => {
      if (w.fadeRun !== run) return
      const pseudos = new Set(document.getAnimations().map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? ''))
      let n: number | null = null
      let o: number | null = null
      let pair = false
      let plus = false
      if (pseudos.has('::view-transition-new(root)')) {
        // The whole window cross-fades: the old root picture still underneath (when it is shown),
        // the new one fading in over it.
        n = opacity('::view-transition-new(root)')
        o = getComputedStyle(html, '::view-transition-old(root)').display === 'none' ? 0 : opacity('::view-transition-old(root)')
        pair = true
        plus = getComputedStyle(html, '::view-transition-new(root)').mixBlendMode === 'plus-lighter'
      } else {
        // The page's own pictures (main before Artem's second pass, and its first version).
        n = pseudos.has('::view-transition-new(page)') ? opacity('::view-transition-new(page)') : null
        pair = pseudos.has('::view-transition-old(page)')
        const oldName = pair ? '::view-transition-old(page)' : pseudos.has('::view-transition-old(page-old)') ? '::view-transition-old(page-old)' : null
        o = oldName ? opacity(oldName) : null
        plus = pair && n !== null && getComputedStyle(html, '::view-transition-new(page)').mixBlendMode === 'plus-lighter' && getComputedStyle(html, '::view-transition-old(page)').mixBlendMode === 'plus-lighter'
      }
      if (n !== null || o !== null) w.fade.push({ t: t - t0, o, n, pair, plus })
      if (t - t0 < 3000) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await page.getByRole('navigation', { name: 'Places' }).locator(`a[href^="${href}"]`).first().click()
  await expect(page).toHaveURL(new RegExp(href))
  await page.waitForTimeout(1500)
  return page.evaluate(() => {
    const f = (window as unknown as { fade: { t: number; o: number | null; n: number | null; pair: boolean; plus: boolean }[] }).fade
    if (f.length < 2) return { ran: false, coverage: [0, 0], maxStep: 0, middleMs: 0, visibleMs: 0, frames: 0, pair: false } as Fade
    const covers = f.map((x) => {
      const o = x.o ?? 0
      const n = x.n ?? 0
      return x.plus ? o + n : n + o * (1 - n)
    })
    // The change: the new picture's opacity, or (with no old picture in the pair) 1 - the old one's.
    const p = f.map((x) => (x.n !== null ? x.n : 1 - (x.o ?? 0)))
    let maxStep = 0
    for (let i = 1; i < f.length; i++) maxStep = Math.max(maxStep, (Math.abs(p[i] - p[i - 1]) * 16.7) / Math.max(1, f[i].t - f[i - 1].t))
    const at = (v: number) => {
      for (let i = 1; i < f.length; i++) if (p[i] >= v) return f[i - 1].t + ((f[i].t - f[i - 1].t) * (v - p[i - 1])) / Math.max(1e-6, p[i] - p[i - 1])
      return f[f.length - 1].t
    }
    return {
      ran: true,
      coverage: [Math.min(...covers), Math.max(...covers)] as [number, number],
      maxStep: Math.round(maxStep * 1000) / 1000,
      middleMs: Math.round(at(0.75) - at(0.25)),
      visibleMs: Math.round(at(0.98) - at(0.02)),
      frames: p.filter((v) => v > 0.02 && v < 0.98).length,
      pair: f.some((x) => x.pair),
    }
  })
}

test('a tab switch is one cross-fade: no flash of the background, no snap (CPU 1x)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the pseudo-elements are read in Chromium')
  test.setTimeout(120_000)
  await login(page)
  await page.goto('/home')
  await expect(page.getByRole('navigation', { name: 'Places' })).toBeVisible()
  await page.waitForTimeout(1500)
  const tour = ['/notifications', '/tasks', '/documents', '/home']
  const runs: Record<string, Fade[]> = {}
  for (let round = 0; round < 3; round++) {
    for (const href of tour) {
      await page.waitForTimeout(400)
      ;(runs[href] ??= []).push(await fadeOf(page, href))
    }
  }
  const told = Object.entries(runs).map(([href, rs]) => `${href}: ${rs.map((r) => (r.ran ? `cover ${r.coverage.map((c) => c.toFixed(2)).join('-')}, step ${r.maxStep}, middle ${r.middleMs} ms, visible ${r.visibleMs} ms in ${r.frames}f` : 'none')).join('; ')}`).join(' | ')
  test.info().annotations.push({ type: 'cross-fade', description: told })
  console.log(`tab cross-fades: ${told}`)
  for (const [href, rs] of Object.entries(runs)) {
    for (const r of rs) {
      expect(r.ran, `${href}: no page transition: ${told}`).toBe(true)
      // Every frame: the two pictures cover the page together (no background flashing through).
      expect(r.coverage[0], `${href}: the pages' pictures left the background showing: ${told}`).toBeGreaterThanOrEqual(0.97)
      expect(r.coverage[1], `${href}: the pages' pictures covered more than once: ${told}`).toBeLessThanOrEqual(1.03)
    }
    // Timing: the best of the rounds (a shared runner can stall once in a while).
    expect(Math.min(...rs.map((r) => r.maxStep)), `${href}: the change in one frame: ${told}`).toBeLessThanOrEqual(MAX_STEP)
    expect(Math.max(...rs.map((r) => r.middleMs)), `${href}: 25% to 75% of the change: ${told}`).toBeGreaterThanOrEqual(MIN_MIDDLE_MS)
    expect(Math.max(...rs.map((r) => r.visibleMs)), `${href}: how long the change shows: ${told}`).toBeGreaterThanOrEqual(MIN_VISIBLE_MS)
  }
})
