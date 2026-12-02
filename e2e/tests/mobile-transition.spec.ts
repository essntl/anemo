import { expect, type Page, test } from '@playwright/test'
import { fakeModels, login, signOutAfterEach } from './helpers'
import { pageMotionProblems, readPageMotion, recordPageMotion } from './pageMotion'

/*
 * A phone (390x844, DPR 3), after Artem's report of 30 Nov:
 *  - a frame in the middle of Chats list -> chat showed the list shifted up, the top bar as a flat
 *    opaque band, and the chat's header and panel without their frosted glass;
 *  - the Tasks search was squeezed to "Se" beside the project chip and the tag filter.
 *
 * Checked on pixels, the way background.spec.ts does: the background is red and blue stripes, 6 px
 * each (a test-only style). Where the background shows plainly the stripes are sharp; through
 * frosted glass they blur to purple; an opaque fill shows neither.
 */

signOutAfterEach()
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true })

async function useStripedGlass(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('anemo.appearance.thisDevice', '1')
    localStorage.setItem('aiw.appearance', JSON.stringify({
      mode: 'dark',
      glass: true,
      // Frosted glass (since round 5 blur is a choice, and a phone saves power unless told).
      glass_blur: true,
      power_mode: 'full',
      background: { kind: 'gradient', gradient: 'custom', dim: 0, blur: 0, custom_gradient: { colors: ['#ff0000', '#0000ff'], style: 'linear', angle: 90, speed: 'slow' } },
    }))
    addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style')
      style.textContent = '.app-background > * { display: none !important } .app-background { background: repeating-linear-gradient(90deg, #ff0000 0 6px, #0000ff 6px 12px) !important }'
      document.head.append(style)
    })
  })
}

/** A row of 24 pixels on screen: how much red varies along it (sharp stripes: a lot), and how purple it is on average. */
async function row(page: Page, at: { x: number; y: number }): Promise<{ contrast: number; purple: number; rgb: number[] }> {
  const png = await page.screenshot({ clip: { x: at.x, y: at.y, width: 24, height: 1 }, scale: 'css', animations: 'allow' })
  return page.evaluate(async (src) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 24
    canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, 24, 1).data
    const reds: number[] = []
    let r = 0
    let g = 0
    let b = 0
    for (let i = 0; i < 24; i++) {
      reds.push(d[i * 4])
      r += d[i * 4] / 24
      g += d[i * 4 + 1] / 24
      b += d[i * 4 + 2] / 24
    }
    return { contrast: Math.max(...reds) - Math.min(...reds), purple: Math.round((r + b) / 2 - g), rgb: [Math.round(r), Math.round(g), Math.round(b)] }
  }, `data:image/png;base64,${png.toString('base64')}`)
}

/** A row of 24 px in the chat panel with nothing on it (no text, no fill of its own), in the settled chat. */
async function emptyPanelRow(page: Page): Promise<{ x: number; y: number }> {
  const spot = await page.locator('.chat-panel').first().evaluate((panel) => {
    const box = panel.getBoundingClientRect()
    const clear = (x: number, y: number) => {
      let el = document.elementFromPoint(x, y)
      if (!el || !panel.contains(el)) return false
      // Over a glyph the point hits the element holding the text.
      if ([...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) return false
      for (; el && el !== panel; el = el.parentElement) {
        const cs = getComputedStyle(el)
        if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || el.matches('svg, svg *, img, canvas, video')) return false
      }
      return true
    }
    for (let y = box.top + 70; y < box.bottom - 120; y += 6) {
      for (let x = box.left + 4; x < box.left + 120; x += 4) {
        let ok = true
        for (let dx = 0; dx < 24 && ok; dx += 2) ok = clear(x + dx, y)
        if (ok) return { x: Math.round(x), y: Math.round(y) }
      }
    }
    return null
  })
  expect(spot, 'an empty row in the chat panel').not.toBeNull()
  return spot!
}

async function waitIdle(page: Page, id: string) {
  await expect.poll(async () => {
    const c = (await (await page.request.get(`/api/conversations/${id}`)).json()) as { running?: boolean; active_run_id?: string | null }
    return Boolean(c.running || c.active_run_id)
  }, { timeout: 30_000 }).toBe(false)
}

/** Pauses the next view transition at `at` of its length. */
async function pauseNextTransition(page: Page, at: number) {
  await page.evaluate((at) => {
    const w = window as unknown as { pauseAt?: number; paused?: boolean }
    w.pauseAt = at
    w.paused = false
  }, at)
}

test('Chats list -> chat on a phone: nothing jumps, the bar area keeps the background, the chat its frosted glass', async ({ page }) => {
  await useStripedGlass(page)
  // Pauses a transition when asked (pauseNextTransition), for a frame like Artem's.
  await page.addInitScript(() => {
    const start = document.startViewTransition?.bind(document)
    if (!start) return
    document.startViewTransition = ((arg?: ViewTransitionUpdateCallback) => {
      const transition = start(arg)
      const w = window as unknown as { pauseAt?: number; paused?: boolean }
      if (w.pauseAt !== undefined) {
        const at = w.pauseAt
        w.pauseAt = undefined
        void transition.ready.then(() => {
          for (const a of document.getAnimations()) {
            if (!((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition')) continue
            a.pause()
            a.currentTime = Number(a.effect!.getComputedTiming().endTime) * at
          }
          w.paused = true
        }, () => {})
      }
      return transition
    }) as typeof document.startViewTransition
  })
  await login(page)
  const models = await fakeModels(page.request)
  const chat = (await (await page.request.post('/api/conversations', { data: { model_id: models.echo } })).json()) as { id: string }
  try {
    for (const text of ['How do the pages move on a phone?', 'And the top bar?']) {
      await page.request.post(`/api/conversations/${chat.id}/turns`, { data: { text, model_id: models.echo, mode: 'chat' } })
      await waitIdle(page, chat.id)
    }
    await page.goto(`/c/${chat.id}`)
    await expect(page.getByRole('main').getByText('And the top bar?').first()).toBeVisible({ timeout: 15_000 })
    // Glass works when still: the background blurs behind the chat panel (it didn't while the
    // page always had a view-transition-name, a backdrop root).
    const spot = await emptyPanelRow(page)
    const still = await row(page, spot)
    expect(still.contrast, `the chat panel, still: rgb ${still.rgb} (sharp stripes: no blur)`).toBeLessThan(40)

    // The slide in: where the pages are, frame by frame.
    await page.goto('/chats')
    const link = page.getByRole('main').locator(`a[href="/c/${chat.id}"]`).first()
    await expect(link).toBeVisible()
    await page.waitForTimeout(500)
    await recordPageMotion(page)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}`))
    const motion = await readPageMotion(page)
    expect(motion.nav).toBe('push')
    expect(pageMotionProblems(motion)).toEqual([])

    // A frame from the middle of it, like Artem's.
    await page.goto('/chats')
    await expect(link).toBeVisible()
    await page.waitForTimeout(500)
    await pauseNextTransition(page, 0.5)
    await link.click()
    await page.waitForFunction(() => (window as unknown as { paused?: boolean }).paused === true, undefined, { timeout: 5_000 })
    const shift = await page.evaluate(() => {
      const m = new DOMMatrixReadOnly(getComputedStyle(document.documentElement, '::view-transition-new(page)').transform)
      return m.m41
    })
    expect(shift, 'the chat is half way in').toBeGreaterThan(100)
    expect(shift).toBeLessThan(300)
    // The bar area on the left, where the list was: the background, sharp (no opaque band).
    const bar = await row(page, { x: 40, y: 3 })
    expect(bar.contrast, `the top bar area mid-slide: rgb ${bar.rgb} (an opaque fill hides the stripes)`).toBeGreaterThan(80)
    // The arriving chat's panel: frosted (blurred, and the background's colour through it).
    const glass = await row(page, { x: spot.x + Math.round(shift), y: spot.y })
    expect(glass.contrast, `the chat panel mid-slide: rgb ${glass.rgb} (sharp stripes: no blur)`).toBeLessThan(40)
    expect(glass.purple, `the chat panel mid-slide: rgb ${glass.rgb} (no background through it: an opaque fill)`).toBeGreaterThan(20)
    await page.evaluate(() => { for (const a of document.getAnimations()) a.finish() })
  } finally {
    await page.request.delete(`/api/conversations/${chat.id}`).catch(() => undefined)
  }
})

test('a filter row on a phone never squeezes its search field (Tasks with a project and tags)', async ({ page }) => {
  await login(page)
  const project = await (await page.request.post('/api/projects', { data: { name: `Squeeze ${Date.now()}` } })).json() as { id: string }
  const task = await (await page.request.post('/api/tasks', { data: { title: 'A tagged task', project_id: project.id, tags: ['day-plan'] } })).json() as { id: string }
  try {
    // As on Artem's phone: a project chosen, so its chip leads the row, then All tags and List/Board.
    await page.evaluate((id) => localStorage.setItem('anemo-project', JSON.stringify({ state: { scope: { projectId: id, view: 'all' } }, version: 2 })), project.id)
    // How much room is left depends on the project chip's width: a short name (Artem's "Anemo"
    // left the search 59 px), and longer ones that wrap the row elsewhere.
    const visits: [string, string][] = [
      ...['Qa', 'Anemq', 'Mid name', 'A longer project'].flatMap((name) => [[name, '/tasks'], [name, '/tasks?view=board']] as [string, string][]),
      ...['/documents', '/files', '/memory', '/runs'].map((path) => ['Anemq', path] as [string, string]),
    ]
    let named = ''
    for (const [name, path] of visits) {
      if (name !== named) {
        expect((await page.request.put(`/api/projects/${project.id}`, { data: { name } })).ok(), `renamed to ${name}`).toBe(true)
        named = name
      }
      await page.goto(path)
      const main = page.getByRole('main')
      await expect(main.locator('input').first()).toBeVisible({ timeout: 15_000 })
      if (path.startsWith('/tasks')) await expect(main.getByRole('group', { name: 'Filters' }).getByText('All tags')).toBeVisible()
      const fields = await main.evaluate((el) => [...el.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=hidden])')]
        .map((input) => ({ input, box: input.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.top < 280)
        .map(({ input, box }) => ({ name: input.getAttribute('aria-label') ?? input.getAttribute('placeholder'), width: Math.round(box.width), right: Math.round(box.right) })))
      expect(fields.length, `${path}: a field near the top`).toBeGreaterThan(0)
      for (const f of fields) {
        expect(f.width, `${path} (project ${name}): ${f.name} is ${f.width} px wide`).toBeGreaterThanOrEqual(120)
        expect(f.right, `${path}: ${f.name} runs past the screen's edge`).toBeLessThanOrEqual(390)
      }
    }
  } finally {
    await page.request.delete(`/api/tasks/${task.id}`).catch(() => undefined)
    await page.request.delete(`/api/projects/${project.id}`).catch(() => undefined)
  }
})

type DockFrame = { t: number; clock: number; y: number; o: number; h: number; pageX: number | null; pageW: number }

/**
 * Where the tab bar's picture is in every frame of the next page change (its y offset from where
 * it rests, and its opacity), and the arriving page's picture (its x offset), when it slides.
 */
async function recordDock(page: Page): Promise<void> {
  await page.evaluate(() => {
    const html = document.documentElement
    const w = window as unknown as { dock: DockFrame[]; dockStart: number }
    w.dock = []
    w.dockStart = performance.now()
    const tick = (t: number) => {
      // Only a picture that is there and moving (an absent one still has a computed style).
      const animated = new Set(document.getAnimations().map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? ''))
      // The page sliding in or out (a push or pop): the new page's picture, else the old one's.
      let pageX: number | null = null
      for (const p of ['::view-transition-new(page)', '::view-transition-old(page-old)']) {
        if (pageX !== null || !animated.has(p)) continue
        const cs = getComputedStyle(html, p)
        pageX = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform).m41
      }
      for (const p of ['::view-transition-old(tabbar)', '::view-transition-new(tabbar)']) {
        if (!animated.has(p)) continue
        // The slide's own clock: how far into its 280 ms this frame shows it.
        const anim = document.getAnimations().find((a) => (a.effect as KeyframeEffect | null)?.pseudoElement === p)
        const clock = Number(anim?.currentTime ?? 0)
        const cs = getComputedStyle(html, p)
        if (cs.display === 'none' || cs.width === 'auto' || !parseFloat(cs.width)) continue
        const m = new DOMMatrixReadOnly(cs.transform === 'none' ? undefined : cs.transform)
        w.dock.push({ t, clock, y: m.m42, o: Number(cs.opacity), h: parseFloat(cs.height), pageX, pageW: innerWidth })
      }
      if (t - w.dockStart < 2000) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
}

async function dockFrames(page: Page): Promise<DockFrame[]> {
  await page.waitForTimeout(1500)
  return page.evaluate(() => (window as unknown as { dock: DockFrame[] }).dock)
}

/**
 * Frames that show the tab bar between 10% and 90% of its way (Artem, 1 Dec: opening a chat its
 * slide was squeezed into 3 such frames, the first ones lost while the chat was first drawn).
 */
const between = (frames: DockFrame[]) => frames.filter((f) => f.y >= 0.1 * f.h && f.y <= 0.9 * f.h).length
/** The same for the page sliding in or out. */
const pageBetween = (frames: DockFrame[]) =>
  frames.filter((f) => f.pageX !== null && Math.abs(f.pageX) >= 0.1 * f.pageW && Math.abs(f.pageX) <= 0.9 * f.pageW).length
/**
 * How many such frames this machine can show. The tab bar is between 10% and 90% of its way for
 * about 100 ms of the 280 ms slide: at 60 frames a second that is 6 frames, but a runner that draws
 * one every 50-55 ms (GitHub's, without a GPU) shows 1 or 2 whatever the app does, as the frames
 * happen to fall (57, 57, 23, 6, 0 px on a Back there). So 4 are asked where the machine draws at
 * least 40 a second (the median time between the slide's frames), else 1: it is seen moving, not
 * just there and gone. The start (below) is checked everywhere.
 */
const framesExpected = (frames: DockFrame[]) => {
  const moving = frames.filter((f) => f.y > 0.5)
  const gaps = moving.slice(1).map((f, i) => f.t - moving[i].t).sort((a, b) => a - b)
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 16.7
  return { median: Math.round(median), frames: median <= 25 ? 4 : 1 }
}

test('the tab bar slides off when a chat opens and back on Back, with the page (Artem: "it just disappears")', async ({ page }) => {
  test.setTimeout(240_000)
  // Artem's look: frosted glass over a background (drawing a chat for the first time costs more).
  await page.addInitScript(() => {
    localStorage.setItem('anemo.appearance.thisDevice', '1')
    localStorage.setItem('aiw.appearance', JSON.stringify({
      mode: 'dark',
      glass: true,
      // Frosted, as in useStripedGlass: since perf/power the blur is its own switch, and a
      // phone with no battery answer runs in Saver, which would test a different look.
      glass_blur: true,
      power_mode: 'full',
      background: { kind: 'gradient', gradient: 'custom', dim: 0, blur: 0, custom_gradient: { colors: ['#4b2fb0', '#4f86c6'], style: 'linear', angle: 135, speed: 'slow' } },
    }))
  })
  await login(page)
  const models = await fakeModels(page.request)
  const chat = (await (await page.request.post('/api/conversations', { data: { model_id: models.echo } })).json()) as { id: string }
  try {
    // A long chat with real content (lists, code, a table; 60 messages, the virtualized list), so
    // drawing it for the first time takes a while, as Artem's do: the slide used to lose its
    // first frames to that draw.
    for (let n = 1; n <= 30; n++) {
      const text = [
        `Where does the tab bar go, part ${n}?`, '',
        '- it slides down with the chat', '- and comes back up on Back', '- with the page, not after it', '',
        '```ts', `export const slide${n} = (from: number, to: number) => ({ from, to, ms: 280 })`, '```', '',
        '| frame | where |', '|---|---|', `| ${n} | ${n * 10}% |`,
      ].join('\n')
      await page.request.post(`/api/conversations/${chat.id}/turns`, { data: { text, model_id: models.echo, mode: 'chat' } })
      await waitIdle(page, chat.id)
    }
    await page.goto('/chats')
    const link = page.getByRole('main').locator(`a[href="/c/${chat.id}"]`).first()
    await expect(link).toBeVisible()
    await expect(page.locator('.tabbar')).toBeVisible()
    await page.waitForTimeout(500)

    // Into the chat: it leaves downwards, step by step, never jumping back up.
    await recordDock(page)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}`))
    const out = await dockFrames(page)
    console.log(`tab bar out (y/page x): ${out.map((f) => `${Math.round(f.y)}/${f.pageX === null ? '-' : Math.round(f.pageX)}`).join(' ')}`)
    const told = (fs: DockFrame[]) => fs.map((f) => `${Math.round(f.y)}/${f.pageX === null ? '-' : Math.round(f.pageX)}`).join(' ')
    const outCan = framesExpected(out)
    test.info().annotations.push({ type: 'tab bar out', description: `${told(out)} (a frame every ${outCan.median} ms)` })
    expect(between(out), `frames of the tab bar between 10% and 90% of its way out (y/page x, a frame every ${outCan.median} ms): ${told(out)}`).toBeGreaterThanOrEqual(outCan.frames)
    expect(pageBetween(out), `frames of the chat between 10% and 90% of its way in (y/page x, a frame every ${outCan.median} ms): ${told(out)}`).toBeGreaterThanOrEqual(outCan.frames)
    // It starts from where it rests: the first frame that shows it moving comes within a frame or
    // so of the slide's start on its own clock, not a third of the way in (the chat's first draw
    // used to eat its first 110-140 ms). In frames of this machine: 1.5 of them, and one more for
    // the frame the push waits on (a runner drawing every 80 ms is allowed 140 ms; at 60 a second,
    // 42 ms).
    const firstMoving = out.find((f) => f.y > 0.5)
    const startLimit = 1.5 * outCan.median + 16.7
    expect(firstMoving?.clock ?? 0, `the slide's own clock at the first frame of the tab bar moving (limit ${Math.round(startLimit)} ms; y/page x): ${told(out)}`).toBeLessThanOrEqual(startLimit)
    for (let i = 1; i < out.length; i++) expect(out[i].y, `it only moves down: ${told(out)}`).toBeGreaterThanOrEqual(out[i - 1].y - 0.5)
    await expect(page.locator('.tabbar')).toHaveCount(0)

    // Back: it comes up the same way.
    await page.waitForTimeout(500)
    await recordDock(page)
    await page.getByRole('main').getByRole('link', { name: 'Back' }).first().click()
    await expect(page).toHaveURL(/\/chats/)
    const back = await dockFrames(page)
    const backCan = framesExpected(back)
    expect(between(back), `frames of the tab bar between 10% and 90% of its way back (y/page x, a frame every ${backCan.median} ms): ${told(back)}`).toBeGreaterThanOrEqual(backCan.frames)
    expect(pageBetween(back), `frames of the list between 10% and 90% of its way back (y/page x, a frame every ${backCan.median} ms): ${told(back)}`).toBeGreaterThanOrEqual(backCan.frames)
    for (let i = 1; i < back.length; i++) expect(back[i].y, `it only moves up: ${told(back)}`).toBeLessThanOrEqual(back[i - 1].y + 0.5)
    await expect(page.locator('.tabbar')).toBeVisible()
  } finally {
    await page.request.delete(`/api/conversations/${chat.id}`).catch(() => undefined)
  }
})
