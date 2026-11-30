import { expect, test } from '@playwright/test'
import { FakeComputer, type FakeJob, jobId } from './fakeDevice'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'
import { offenders, PHONE_PAGES } from './phoneFit.mjs'

/*
 * Phone fit (spec 30 §2): at 360, 390 and 412 px nothing on any page or open sheet scrolls
 * sideways or sticks out of the screen, except rows meant to scroll (`.no-scrollbar`,
 * `[data-scroll-row]`), code and tables. Runs in the "mobile" project (Pixel 7, touch).
 */

signOutAfterEach()

const WIDTHS = [360, 390, 412]

for (const width of WIDTHS) {
  test(`every page fits a ${width} px phone`, async ({ page }) => {
    test.setTimeout(150_000)
    await ignoreAppEvents(page)
    await login(page)
    await page.setViewportSize({ width, height: 844 })
    const found: string[] = []
    for (const path of PHONE_PAGES) {
      await page.goto(path)
      await expect(page.locator('#main-column')).toBeVisible()
      await page.waitForLoadState('networkidle').catch(() => undefined)
      for (const line of await page.evaluate(offenders)) found.push(`${path}: ${line}`)
    }
    expect(found).toEqual([])
  })
}

test('All chats on a phone: one project chip, one row of filters that fits, actions once chats are selected', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/chats?all=1')
    const filters = page.getByRole('main').getByRole('group', { name: 'Filters' }).first()
    await expect(filters.getByRole('combobox', { name: 'Show' })).toBeVisible()
    // The shared project chip only: the page's own project picker beside it is gone (30 Nov).
    await expect(filters.getByRole('button', { name: /^Showing / })).toHaveCount(1)
    await expect(filters.getByRole('combobox', { name: 'Project' })).toHaveCount(0)
    // The row fits as it is: it does not need to scroll sideways (the tag and the time are in the ⋯).
    expect(await filters.evaluate((el) => el.scrollWidth - el.clientWidth), `at ${width} px`).toBeLessThanOrEqual(1)
    // What to do with selected chats shows once something is selected.
    const actions = page.getByRole('toolbar', { name: 'Actions for the selected chats' })
    await expect(actions).toBeHidden()
    const first = page.getByRole('main').getByRole('checkbox', { name: /^Select / }).first()
    if (await first.count()) {
      await first.click()
      await expect(actions).toBeVisible()
      await first.click()
    }
  }
})

test('the More sheet fits, its names on one line, without the keyboard', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/home')
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).tap()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await expect(sheet.getByRole('region', { name: 'All pages' })).toBeVisible()
    expect(await page.evaluate(offenders), `at ${width} px`).toEqual([])
    // Nothing is focused to type in, so no keyboard comes up over the sheet.
    await expect(sheet.getByRole('textbox', { name: 'Search' })).not.toBeFocused()
    // Each tile's name is one line ("Automations" used to break into "Automation / s").
    const tiles = sheet.getByRole('region', { name: 'All pages' }).locator('a[data-page], a[href="/settings"]')
    expect(await tiles.count()).toBeGreaterThan(4)
    for (const height of await tiles.evaluateAll((els) => els.map((el) => el.lastElementChild!.getBoundingClientRect().height))) {
      expect(height).toBeLessThan(24)
    }
    await page.keyboard.press('Escape')
  }
})

test('a Code job on a phone: one compact header, Cancel and Git in its ⋯', async ({ page, baseURL }) => {
  await ignoreAppEvents(page)
  await login(page)
  const s = Date.now().toString(36)
  let computer: FakeComputer | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, `E2E fit PC ${s}`)
    // Anemo Desktop that lets Anemo cancel a job.
    computer.offer({ control: true, code_start: true, code_input: true })
    const id = jobId()
    const job: FakeJob = {
      id, device_job_dir: `C:\\anemo-bridge\\jobs\\${id}`, project: `e2e-fit-${s}`, dir: 'C:\\dev\\fit',
      started: new Date().toISOString(), prompt: `Make the phone header fit ${s}: one row with the title and the state`,
      resume_session: null, model: null, pid: 4242, state: 'running', ended: null, branch: null, stderr_tail: null,
    }
    computer.job(job)
    expect(await computer.ackAtLeast(id, 0)).toBe(0)
    await page.setViewportSize({ width: 360, height: 844 })
    await page.goto('/code')
    await page.getByRole('region', { name: `e2e-fit-${s}`, exact: true }).getByTestId('code-thread').tap()
    const actions = page.getByRole('button', { name: 'Job actions' })
    await expect(actions).toBeVisible()
    // One row: no Job/Git tabs row above it, no Cancel button in it.
    await expect(page.getByRole('tablist', { name: 'What to show' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Cancel job' })).toHaveCount(0)
    expect(await page.evaluate(offenders)).toEqual([])
    await actions.tap()
    const menu = page.getByRole('dialog', { name: 'Job actions' })
    await expect(menu.getByRole('button', { name: 'Cancel job' })).toBeVisible()
    await menu.getByRole('button', { name: 'Git' }).tap()
    // Git shows with its tabs, the way back to the job among them.
    await expect(page.getByRole('tab', { name: 'Git' })).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('tab', { name: 'Job' }).tap()
    await expect(page.getByRole('button', { name: 'Job actions' })).toBeVisible()
  } finally {
    await computer?.remove()
  }
})
