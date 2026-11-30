import { expect, type Page, test } from '@playwright/test'
import { fakeModels, login, signOutAfterEach } from './helpers'

/*
 * A performance guard (spec 30 §3, running-chat performance). Opening a chat whose agent is
 * working (a long history, a growing list of tool steps, text streaming in) made the page's
 * entrance stutter: the whole history's markdown was drawn in the frame the animation began,
 * and every streamed token drew the chat again. This switches to such a chat from the Chats
 * list, with the CPU slowed down 2x, and fails when a frame during the entrance takes longer
 * than 50 ms.
 *
 * It runs on its own after everything else (the `perf` project), so other tests don't share
 * the CPU with it. A shared runner can still stall once in a while: of three switches, the
 * smoothest counts. A real regression makes all three slow.
 */

signOutAfterEach()

const LONGEST_FRAME_MS = 50
const CPU_SLOWDOWN = 2

type Conversation = { id: string; running?: boolean; active_run_id?: string | null; status?: string }

async function waitIdle(page: Page, id: string) {
  await expect.poll(async () => {
    const c = (await (await page.request.get(`/api/conversations/${id}`)).json()) as Conversation
    return Boolean(c.running || c.active_run_id || c.status === 'running')
  }, { timeout: 30_000 }).toBe(false)
}

/** Opens the chat from the Chats list and returns the longest frame of its entrance (ms). */
async function longestEntranceFrame(page: Page, chatId: string): Promise<number> {
  await page.goto('/chats')
  const link = page.getByRole('main').locator(`a[href="/c/${chatId}"]`).first()
  await expect(link).toBeVisible()
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const w = window as unknown as { perf: { stamps: number[]; start: number | null; end: number | null } }
    w.perf = { stamps: [], start: null, end: null }
    const loop = (t: number) => {
      w.perf.stamps.push(t)
      if (w.perf.end === null || t < w.perf.end + 40) requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)
    // The chat's entrance: its column rising in (or, if it is ever a view transition again, that).
    new MutationObserver((_, observer) => {
      const column = document.querySelector('.page-enter')
      if (!column) return
      observer.disconnect()
      w.perf.start = performance.now()
      void Promise.all(column.getAnimations().map((a) => a.finished)).then(() => {
        w.perf.end = performance.now()
      })
    }).observe(document.body, { childList: true, subtree: true })
  })
  await link.click()
  await page.waitForFunction(() => (window as unknown as { perf: { end: number | null } }).perf.end !== null, undefined, { timeout: 10_000 })
  await page.waitForTimeout(100)
  return page.evaluate(() => {
    const { stamps, start, end } = (window as unknown as { perf: { stamps: number[]; start: number; end: number } }).perf
    let longest = 0
    for (let i = 1; i < stamps.length; i++) {
      // A frame that ends inside the entrance (from its first frame to its last).
      if (stamps[i] > start && stamps[i - 1] < end) longest = Math.max(longest, stamps[i] - stamps[i - 1])
    }
    return Math.round(longest)
  })
}

test('switching to a running chat: no frame of its entrance takes longer than 50 ms (CPU 2x slower)', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'CPU throttling needs Chromium (CDP)')
  test.setTimeout(240_000)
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
    await expect(page.getByRole('main').getByText(/Step 3:/)).toBeVisible({ timeout: 30_000 })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN })
    const frames: number[] = []
    for (let i = 0; i < 3; i++) frames.push(await longestEntranceFrame(page, chat.id))
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    test.info().annotations.push({ type: 'longest frames (ms)', description: frames.join(', ') })
    expect(Math.min(...frames), `longest entrance frame of each switch: ${frames.join(', ')} ms`).toBeLessThanOrEqual(LONGEST_FRAME_MS)
  } finally {
    // Stop the run and leave nothing behind.
    const c = (await (await page.request.get(`/api/conversations/${chat.id}`)).json()) as Conversation
    if (c.active_run_id) await page.request.post(`/api/runs/${c.active_run_id}/cancel`).catch(() => undefined)
    await page.request.delete(`/api/conversations/${chat.id}`).catch(() => undefined)
  }
})
