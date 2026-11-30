import { expect, test } from '@playwright/test'
import { login, recordAnimations, signOutAfterEach } from './helpers'

/*
 * Things animate out the way they came in, and pages cross-fade. These check that
 * the animations really run, not how they look. Nothing is created or changed.
 */

signOutAfterEach()

test('dialogs, dropdowns and the search palette animate when they close', async ({ page }) => {
  const seen = await recordAnimations(page)
  await login(page)
  await page.goto('/tasks')

  // A dialog that only exists while it is open ("New task").
  await page.getByRole('button', { name: 'New task' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // "Visible" is about the page's layout; the opening animation starts with the next frame
  // the browser draws. Closing before that frame would skip it, so wait for it.
  await expect.poll(seen).toEqual(expect.arrayContaining(['dialog-in', 'fade-in']))
  // The notes editor is loaded lazily and mounts a moment after the dialog. On a slow runner
  // drawing it can take longer than a closed dialog may linger (EXIT_LIMIT_MS), so a dialog
  // closed meanwhile is removed before its closing animation starts. Wait until the editor
  // is there and two frames have been drawn.
  await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Notes' })).toBeVisible()
  await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))))
  expect(await seen()).not.toContain('dialog-out')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await seen()).toEqual(expect.arrayContaining(['dialog-in', 'fade-in', 'dialog-out', 'fade-out']))

  const count = async (name: string) => (await seen()).filter((n) => n === name).length
  const closings = () => count('pop-out')
  const afterDialog = await closings()
  // A dropdown: the project filter on All chats (reached within the app, so the record stays).
  await page.getByRole('navigation', { name: 'Places' }).getByRole('link', { name: 'Chats' }).click()
  await expect(page).toHaveURL(/\/chats/)
  let openings = await count('pop-in')
  await page.getByRole('combobox', { name: 'Project' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  await expect.poll(() => count('pop-in')).toBe(openings + 1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('listbox')).toHaveCount(0)
  expect(await closings()).toBe(afterDialog + 1)

  openings = await count('pop-in')
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible()
  await expect.poll(() => count('pop-in')).toBe(openings + 1)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await closings()).toBe(afterDialog + 2)
})

test('going to another page cross-fades; changing a tab on the same page does not', async ({ page }) => {
  // Count the view transitions the app starts.
  await page.addInitScript(() => {
    const counter = window as unknown as { transitions: number }
    counter.transitions = 0
    const start = document.startViewTransition.bind(document)
    document.startViewTransition = ((update: never) => {
      counter.transitions += 1
      return start(update)
    }) as typeof document.startViewTransition
  })
  const transitions = () => page.evaluate(() => (window as unknown as { transitions: number }).transitions)
  await login(page)
  // The first page of a session may redirect to Home (with its own transition): wait
  // until nothing more starts.
  let last = -1
  await expect
    .poll(async () => {
      const now = await transitions()
      const settled = now === last
      last = now
      return settled
    }, { intervals: [300] })
    .toBe(true)
  const before = await transitions()

  await page.getByRole('link', { name: 'Tasks', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  expect(await transitions()).toBe(before + 1)

  await page.getByRole('radio', { name: 'Board' }).click()
  await expect(page).toHaveURL(/view=board/)
  expect(await transitions()).toBe(before + 1)
})

/*
 * The Calendar's view switch (Artem's review of #164): it used to cut from one view to the
 * next. Each change now runs as a view transition of the calendar and its title, zooming
 * between Month, Week and Day and sliding for ‹ ›; with reduced motion it still fades.
 */
async function calendarAnimations(page: import('@playwright/test').Page, act: () => Promise<void>): Promise<string[]> {
  const seen = page.evaluate(() => new Promise<string[]>((done) => {
    const names = new Set<string>()
    const t0 = performance.now()
    const tick = () => {
      for (const a of document.getAnimations()) {
        const pseudo = (a.effect as KeyframeEffect | null)?.pseudoElement
        if (pseudo?.includes('(calendar')) names.add(`${pseudo} ${(a as CSSAnimation).animationName}`)
      }
      if (performance.now() - t0 < 1500) requestAnimationFrame(tick)
      else done([...names].sort())
    }
    requestAnimationFrame(tick)
  }))
  await act()
  return seen
}

for (const reduced of [false, true]) {
  test(`calendar: switching views and days animates${reduced ? ' (reduced motion: a fade)' : ''}`, async ({ page }) => {
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
    await login(page)
    await page.goto('/calendar')
    const views = page.getByRole('radiogroup', { name: 'View' })
    const radio = (name: string) => views.getByRole('radio', { name, exact: true })
    if ((await radio('Month').getAttribute('aria-checked')) !== 'true') {
      await radio('Month').click()
      await expect(radio('Month')).toHaveAttribute('aria-checked', 'true')
    }
    const toWeek = await calendarAnimations(page, () => radio('Week').click())
    const toMonth = await calendarAnimations(page, () => radio('Month').click())
    const next = await calendarAnimations(page, () => page.getByRole('button', { name: 'Next', exact: true }).click())
    if (reduced) {
      for (const seen of [toWeek, toMonth, next]) {
        expect(seen).toEqual(expect.arrayContaining(['::view-transition-new(calendar) fade-in', '::view-transition-old(calendar) fade-out']))
      }
    } else {
      expect(toWeek).toEqual(expect.arrayContaining(['::view-transition-new(calendar) cal-grow-in', '::view-transition-old(calendar) cal-grow-out']))
      expect(toMonth).toEqual(expect.arrayContaining(['::view-transition-new(calendar) cal-shrink-in', '::view-transition-old(calendar) cal-shrink-out']))
      expect(next).toEqual(expect.arrayContaining(['::view-transition-new(calendar) cal-right-in', '::view-transition-old(calendar) cal-left-out']))
    }
    // The dates in the title change with the calendar.
    expect(toWeek).toEqual(expect.arrayContaining(['::view-transition-new(calendar-title) fade-in']))
  })
}
