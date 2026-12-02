import type { Page } from '@playwright/test'

/*
 * Where the page's pictures are on screen in every frame of a page transition (Artem, 30 Nov:
 * "it jumps around left to right during the transition"). The pictures are the view
 * transition's pseudo-elements, not in the DOM: their computed group and image transforms
 * place them. The page you leave is `page-old` (app.css); before the fix it was the old image
 * of `page`, drawn in the new page's box, which this reads too, so a test fails on that build.
 */

type Box = { x: number; y: number }
type Frame = { t: number; animating: boolean; newX: number | null; newY: number | null; oldX: number | null; oldY: number | null }
export type PageMotion = { nav: string | null; before: Box | null; after: Box | null; frames: Frame[] }

/** Starts recording; call right before the click that changes the page. */
export async function recordPageMotion(page: Page): Promise<void> {
  await page.evaluate(() => {
    const html = document.documentElement
    const main = document.querySelector('main.page')
    const box = main?.getBoundingClientRect()
    const part = (p: string) => {
      const cs = getComputedStyle(html, p)
      if (cs.display === 'none' || cs.width === 'auto' || !parseFloat(cs.width)) return null
      const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform)
      const tr = cs.translate === 'none' ? [0, 0] : cs.translate.split(' ').map((v) => parseFloat(v) || 0)
      return { x: m.m41 + (tr[0] ?? 0), y: m.m42 + (tr[1] ?? 0) }
    }
    const at = (g: { x: number; y: number } | null, i: { x: number; y: number } | null) => (g && i ? { x: g.x + i.x, y: g.y + i.y } : null)
    const w = window as unknown as { pageMotion: { start: number; before: Box | null; frames: Frame[]; nav: string | null } }
    w.pageMotion = { start: performance.now(), before: box ? { x: box.x, y: box.y } : null, frames: [], nav: null }
    const tick = (t: number) => {
      const animating = document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition'))
      let n = null
      let o = null
      if (animating) {
        w.pageMotion.nav ??= html.dataset.nav ?? null
        n = at(part('::view-transition-group(page)'), part('::view-transition-new(page)'))
        o = at(part('::view-transition-group(page-old)'), part('::view-transition-old(page-old)')) ?? at(part('::view-transition-group(page)'), part('::view-transition-old(page)'))
      }
      w.pageMotion.frames.push({ t: t - w.pageMotion.start, animating, newX: n?.x ?? null, newY: n?.y ?? null, oldX: o?.x ?? null, oldY: o?.y ?? null })
      if (t - w.pageMotion.start < 3000) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

/** The recording, once the transition is over (and the page settled). */
export async function readPageMotion(page: Page): Promise<PageMotion> {
  await page.waitForFunction(() => {
    const m = (window as unknown as { pageMotion: { frames: Frame[] } }).pageMotion
    let last = -1
    m.frames.forEach((f, i) => { if (f.animating) last = i })
    return last >= 0 && m.frames.length > last + 3
  }, undefined, { timeout: 5_000 }).catch(() => undefined)
  return page.evaluate(() => {
    const m = (window as unknown as { pageMotion: { before: Box | null; frames: Frame[]; nav: string | null } }).pageMotion
    const box = document.querySelector('main.page')?.getBoundingClientRect()
    return { nav: m.nav, before: m.before, after: box ? { x: box.x, y: box.y } : null, frames: m.frames }
  })
}

/** Direction changes in a series (sub-pixel steps don't count). */
function reversals(xs: number[]): number {
  let n = 0
  let dir = 0
  for (let i = 1; i < xs.length; i++) {
    const d = Math.abs(xs[i] - xs[i - 1]) < 0.5 ? 0 : Math.sign(xs[i] - xs[i - 1])
    if (d && dir && d !== dir) n++
    if (d) dir = d
  }
  return n
}

/**
 * What is wrong with the page's motion: empty when the page you leave starts where it was, the
 * page you arrive at ends where it settles, neither moves back and forth, and (for a fade)
 * neither moves sideways at all.
 */
export function pageMotionProblems(m: PageMotion): string[] {
  const problems: string[] = []
  const anim = m.frames.filter((f) => f.animating)
  const round = (v: number | null | undefined) => (v === null || v === undefined ? '-' : Math.round(v))
  const trace = `old x ${anim.map((f) => round(f.oldX)).join(',')}; new x ${anim.map((f) => round(f.newX)).join(',')}`
  if (anim.length < 4) problems.push(`the transition animated in ${anim.length} frames`)
  const firstOld = anim.find((f) => f.oldX !== null)
  // Where the page you leave first shows, against where it was: a jump was 48-280 px (a picture
  // drawn in the wrong box, #172). A phone's push starts one frame in (app/slideClock.ts: it waits
  // there for the chat's first draw), so it has moved by a pixel or two on its own.
  const START_PX = 3
  if (m.before && firstOld) {
    if (Math.abs(firstOld.oldX! - m.before.x) > START_PX) problems.push(`the page you leave jumped sideways from x ${round(m.before.x)} to ${round(firstOld.oldX)} (${trace})`)
    if (Math.abs(firstOld.oldY! - m.before.y) > START_PX) problems.push(`the page you leave jumped from y ${round(m.before.y)} to ${round(firstOld.oldY)}`)
  }
  const olds = [m.before?.x, ...anim.map((f) => f.oldX)].filter((v): v is number => typeof v === 'number')
  const news = [...anim.map((f) => f.newX), m.after?.x].filter((v): v is number => typeof v === 'number')
  if (reversals(olds) > 0) problems.push(`the page you leave moved back and forth: ${olds.map(round).join(',')}`)
  if (reversals(news) > 0) problems.push(`the page you arrive at moved back and forth: ${news.map(round).join(',')}`)
  if (m.nav === 'fade') {
    if (olds.some((x) => Math.abs(x - olds[0]) > 1)) problems.push(`a fade moved the page you leave sideways: ${olds.map(round).join(',')}`)
    if (news.some((x) => Math.abs(x - news[news.length - 1]) > 1)) problems.push(`a fade moved the page you arrive at sideways: ${news.map(round).join(',')}`)
  }
  return problems
}
