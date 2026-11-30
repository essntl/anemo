import { expect, type Page, test } from '@playwright/test'
import { fakeModels, login, signOutAfterEach } from './helpers'
import { type PageMotion, pageMotionProblems, readPageMotion, recordPageMotion } from './pageMotion'

/*
 * A performance guard (spec 30 §3, running-chat performance). Opening a chat whose agent is
 * working (a long history, a growing list of tool steps, text streaming in) made the page's
 * entrance stutter: the whole history's markdown was drawn in the frame the animation began,
 * and every streamed token drew the chat again. This switches to such a chat from the Inbox,
 * with the CPU slowed down 2x, and fails when a frame during the entrance takes longer
 * than 50 ms, and when there is no entrance at all: the page transition must run (a hard cut
 * made the frames look fine once, Artem 30 Nov), animating in several frames.
 *
 * It runs on its own after everything else (the `perf` project), so other tests don't share
 * the CPU with it. A shared runner can still stall once in a while: of three switches, the
 * smoothest counts. A real regression makes all three slow.
 *
 * It also holds the page still sideways (Artem, 30 Nov: "it jumps around left to right"): in
 * every frame the Inbox's picture stays where the Inbox was and the chat's where the chat
 * settles, neither moving back and forth (tests/pageMotion.ts). That is geometry, not timing,
 * read in a fourth switch of its own.
 */

signOutAfterEach()

const LONGEST_FRAME_MS = 50
/**
 * The frame before the transition's animation, while the browser pictures the old page and the
 * new one. Every page transition has it (#164's Chats list -> Inbox measured 130-770 ms at 2x
 * on a dev VM), and it varies a lot from run to run, so it is reported, and only a stall far
 * beyond any page transition's fails. The animation itself is what is held to 50 ms.
 */
const FIRST_FRAME_MS = 800
const CPU_SLOWDOWN = 2
/** Frames in which the page transition is animating: a cut has none. */
const MIN_ANIMATED_FRAMES = 4

type Conversation = { id: string; running?: boolean; active_run_id?: string | null; status?: string }

async function waitIdle(page: Page, id: string) {
  await expect.poll(async () => {
    const c = (await (await page.request.get(`/api/conversations/${id}`)).json()) as Conversation
    return Boolean(c.running || c.active_run_id || c.status === 'running')
  }, { timeout: 30_000 }).toBe(false)
}

type Entrance = { ran: boolean; first: number; longest: number; animated: number; called: number; ready: number; motion?: PageMotion }

/**
 * From the Inbox, Chats on the rail (it reopens the chat that was open: the running one), in the
 * app as in use. `ran`: its page transition ran; `first`: the frame before its animation (click
 * → its first picture); `longest`: the longest frame of the animation, to its end (ms);
 * `animated`: frames in which it was animating.
 */
async function entranceFrames(page: Page, chatId: string, watchMotion = false): Promise<Entrance> {
  const rail = page.getByRole('navigation', { name: 'Places' })
  await rail.locator('a[href="/notifications"]').first().click()
  await expect(page).toHaveURL(/\/notifications/)
  const link = rail.locator(`a[href="/c/${chatId}"]`).first()
  await expect(link).toBeVisible()
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const w = window as unknown as { perf: { stamps: number[]; animating: boolean[]; start: number | null; end: number | null; clicked: number } }
    w.perf = { stamps: [], animating: [], start: null, end: null, clicked: performance.now() }
    const loop = (t: number) => {
      w.perf.stamps.push(t)
      // Whether the page transition is animating in this frame (its ::view-transition parts).
      w.perf.animating.push(document.getAnimations().some((a) => ((a.effect as KeyframeEffect | null)?.pseudoElement ?? '').startsWith('::view-transition')))
      if (t - w.perf.clicked < 4000 && (w.perf.end === null || t < w.perf.end + 40)) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
  })
  if (watchMotion) await recordPageMotion(page)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`/c/${chatId}`))
  // The transition's end, or long enough to be sure there was none.
  await page.waitForFunction(() => (window as unknown as { perf: { end: number | null } }).perf.end !== null, undefined, { timeout: 4_000 }).catch(() => undefined)
  await page.waitForTimeout(100)
  const motion = watchMotion ? await readPageMotion(page) : undefined
  const frames: Entrance = await page.evaluate(() => {
    const { stamps, animating, start, end, clicked, called } = (window as unknown as { perf: { stamps: number[]; animating: boolean[]; start: number | null; end: number | null; clicked: number; called?: number } }).perf
    if (start === null || end === null) return { ran: false, first: 0, longest: 0, animated: 0, called: 0, ready: 0 }
    // The first frame drawn once the transition started: its first picture.
    const shown = stamps.findIndex((t) => t > start)
    const first = shown > 0 ? stamps[shown] - stamps[shown - 1] : 0
    let longest = 0
    for (let i = shown + 1; i < stamps.length && stamps[i - 1] < end; i++) longest = Math.max(longest, stamps[i] - stamps[i - 1])
    const animated = animating.filter((a) => a).length
    return { ran: true, first: Math.round(first), longest: Math.round(longest), animated, called: Math.round((called ?? 0) - clicked), ready: Math.round(start - clicked) }
  })
  return { ...frames, motion }
}

test('switching to a running chat: no frame of its entrance takes longer than 50 ms (CPU 2x slower)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CPU throttling needs Chromium (CDP)')
  test.setTimeout(240_000)
  // The chat's entrance is the page transition: from when it starts (the wait before it, with no
  // frame drawn, counts as the first frame) to its end.
  await page.addInitScript(() => {
    const start = document.startViewTransition?.bind(document)
    if (!start) return
    document.startViewTransition = ((arg?: ViewTransitionUpdateCallback) => {
      const transition = start(arg)
      const w = window as unknown as { perf?: { start: number | null; end: number | null } }
      const perf = w.perf
      if (perf && perf.start === null) {
        ;(perf as { called?: number }).called = performance.now()
        void transition.ready.then(() => {
          perf.start = performance.now()
        }, () => {})
        void transition.finished.then(() => {
          perf.end = performance.now()
        })
      }
      return transition
    }) as typeof document.startViewTransition
  })
  await login(page)
  const models = await fakeModels(page.request, ['busy'])
  const create = await page.request.post('/api/conversations', { data: { model_id: models.echo } })
  const chat = (await create.json()) as Conversation
  // A history with real Markdown in it: lists, highlighted code, a table.
  for (let n = 1; n <= 10; n++) {
    const text = [
      `Question ${n}: how should the daily plan handle the evening log?`, '',
      '- the planning time comes', '- the agent proposes time blocks', '',
      '```ts', `export const plan${n} = (tasks: string[]) => tasks.map((t, i) => ({ start: 9 + i, t }))`, '```', '',
      '| step | when |', '|---|---|', `| ${n} | 07:30 |`,
    ].join('\n')
    await page.request.post(`/api/conversations/${chat.id}/turns`, { data: { text, model_id: models.echo, mode: 'chat' } })
    await waitIdle(page, chat.id)
  }
  // A turn that keeps running: tool steps one after another, text streaming between them.
  await page.request.post(`/api/conversations/${chat.id}/turns`, {
    data: { text: 'start the daily plan job and keep going', model_id: models.busy, mode: 'agent' },
  })
  try {
    await page.goto(`/c/${chat.id}`)
    // A few steps in (each model call's text starts "Step <n>:", counted with the history).
    await expect(page.getByRole('main').getByText(/^Step \d+:/).nth(2)).toBeVisible({ timeout: 30_000 })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
    const runs: Entrance[] = []
    for (let i = 0; i < 3; i++) runs.push(await entranceFrames(page, chat.id))
    // Once more, reading where the pages are in every frame (style work of its own, so not in
    // a timed switch).
    const watched = await entranceFrames(page, chat.id, true)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    const told = runs.map((r) => (r.ran ? `first ${r.first} / longest ${r.longest} / ${r.animated} animated frames (called ${r.called}, ready ${r.ready})` : 'NO transition')).join(', ')
    test.info().annotations.push({ type: 'frames (ms)', description: told })
    console.log(`running-chat entrance frames (ms): ${told}`)
    // Every switch animates: a cut (no transition, or one that barely runs) fails, however smooth.
    for (const r of runs) {
      expect(r.ran, `the chat appeared without its page transition: ${told}`).toBe(true)
      expect(r.animated, `frames in which the transition was animating: ${told}`).toBeGreaterThanOrEqual(MIN_ANIMATED_FRAMES)
    }
    // Nothing jumps sideways or moves back and forth, in any of the switches.
    expect(watched.motion ? pageMotionProblems(watched.motion) : ['not recorded'], 'where the pages are in the transition').toEqual([])
    expect(Math.min(...runs.map((r) => r.longest)), `longest frame of each entrance: ${told}`).toBeLessThanOrEqual(LONGEST_FRAME_MS)
    expect(Math.min(...runs.map((r) => r.first)), `the frame that draws the chat: ${told}`).toBeLessThanOrEqual(FIRST_FRAME_MS)
  } finally {
    // Stop the run and leave nothing behind.
    const c = (await (await page.request.get(`/api/conversations/${chat.id}`)).json()) as Conversation
    if (c.active_run_id) await page.request.post(`/api/runs/${c.active_run_id}/cancel`).catch(() => undefined)
    await page.request.delete(`/api/conversations/${chat.id}`).catch(() => undefined)
  }
})
