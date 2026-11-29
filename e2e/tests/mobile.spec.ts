import { expect, type Page, test } from '@playwright/test'
import { FakeComputer, jobId } from './fakeDevice'
import { answerPrompt, confirmWith, fakeModels, login, openMessageBox, pickModel, recordAnimations, removeTrack, signOutAfterEach, startMusic, useHomeLayout, ignoreAppEvents } from './helpers'

/*
 * Phone layout and installable-app checks. Runs in the "mobile" project
 * (Pixel 7 viewport with touch; see playwright.config.ts).
 */

signOutAfterEach()

const SCREENS = [
  '/',
  '/home',
  '/files',
  '/documents',
  '/tasks',
  '/tasks?view=board',
  '/calendar',
  '/focus',
  '/music',
  '/settings/focus',
  '/runs',
  '/runs?kind=all',
  '/agents',
  '/agents?tab=skills',
  '/settings',
  '/settings/general',
  '/settings/appearance',
  '/settings/providers',
  '/settings/permissions',
  '/settings/workspace',
  '/settings/web',
  '/settings/memory',
  '/settings/notifications',
  '/settings/mcp',
  '/settings/usage',
  '/search?q=test',
  '/chats',
  '/projects',
  '/automations',
  '/notifications',
  '/memory',
  '/memory?tab=pending',
  '/setup',
  '/settings/advanced',
]

/**
 * Opens the menu drawer the way a phone does where the tab bar shows (there is no menu
 * button on those pages): a swipe from the left, here across the top bar.
 */
async function openMenu(page: Page) {
  // Right after a page load the app may not be listening yet: wait for its tab bar, and
  // swipe again if the first one came too early.
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await expect(async () => {
    await swipe(page, 60, 320, 24)
    await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })
}

async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
}

test('no screen scrolls sideways on a phone', async ({ page }) => {
  await login(page)
  for (const url of SCREENS) {
    await page.goto(url)
    await page.waitForLoadState('networkidle')
    expect(await horizontalOverflow(page), `${url} is wider than the screen`).toBeLessThanOrEqual(0)
  }
})

/**
 * The Inbox's elements that end right of the screen. What is inside a box that scrolls or
 * clips sideways (the kind chips, a code block, a cut-off line) is that box's business:
 * the box itself has to fit. The page's own wrapper clips too, so it doesn't count.
 */
async function widerThanScreen(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const inbox = document.querySelector('main section')!.parentElement!
    return [...inbox.querySelectorAll('*')]
      .filter((el) => {
        const box = el.getBoundingClientRect()
        if (!box.width || box.right <= window.innerWidth + 0.5) return false
        for (let a = el.parentElement; a && a !== inbox; a = a.parentElement) {
          if (getComputedStyle(a).overflowX !== 'visible') return false
        }
        return true
      })
      .map((el) => `${el.tagName} to ${Math.round(el.getBoundingClientRect().right)}px: ${el.textContent?.slice(0, 60)}`)
  })
}

test('the Inbox fits a phone with long titles in running jobs and wake-ups', async ({ page, baseURL }) => {
  await login(page)
  const s = Date.now().toString(36)
  // Long, and partly without spaces, as branch and tool names are.
  const jobTitle = `Follow-up ${s} on PR 154 (branch home/mobile-redesign_check_the_screenshots_and_the_review_comments_again)`
  const chatTitle = `Token-costs ${s} round ended: check the PRs with code_git_github_status_and_report_back_with_the_results`
  const word = `e2e-inbox-${s}-with_a_very_long_word_that_has_no_place_to_break_anywhere_in_it_at_all`
  // The notifications are made up here: long ones of every kind, so the kind chips overflow.
  const kinds = [['agent', '/code/0'], ['automation', null], ['reminder', null], ['agent', null], ['focus', null]]
  const notes = kinds.map(([kind, link], n) => ({
    id: `0190bbbb-0000-7000-8000-00000000000${n}`, title: `Finished: ${word}`, body: `See https://example.com/${word}`,
    level: 'info', kind, link, read_at: null, created_at: new Date().toISOString(),
  }))
  await page.route(/\/api\/notifications\?/, (route) => route.fulfill({ json: notes }))
  await page.route('**/api/notifications/summary', (route) => route.fulfill({ json: { unread: notes.length } }))
  let computer: FakeComputer | undefined
  let chatId: string | undefined
  try {
    computer = await FakeComputer.connect(page.request, baseURL!, `E2E Inbox computer with a rather long name ${s}`)
    const id = jobId()
    computer.job({
      id, device_job_dir: `C:\\anemo-bridge\\jobs\\${id}`, project: `e2e-inbox-${s}`, dir: 'C:\\dev\\inbox',
      started: new Date().toISOString(), prompt: jobTitle, resume_session: null, model: null, pid: 4242,
      state: 'running', ended: null, branch: null, stderr_tail: null,
    })
    expect(await computer.ackAtLeast(id, 0)).toBe(0)

    // A chat that asks to be woken (the fake agent does, with the message as its note).
    const models = await fakeModels(page.request)
    const chat = await page.request.post('/api/conversations', { data: { title: chatTitle, model_id: models.agent } })
    chatId = ((await chat.json()) as { id: string }).id
    const turn = await page.request.post(`/api/conversations/${chatId}/turns`, {
      data: { text: `watch for tasks titled ${word}`, mode: 'agent', model_id: models.agent },
    })
    expect(turn.ok(), await turn.text()).toBe(true)
    await expect.poll(async () => ((await (await page.request.get(`/api/triggers?conversation_id=${chatId}`)).json()) as unknown[]).length, { timeout: 30_000 }).toBe(1)

    await page.goto('/notifications')
    const running = page.getByRole('region', { name: /In progress/ })
    const job = running.getByRole('link', { name: new RegExp(`Follow-up ${s}`) })
    const wake = running.getByRole('link', { name: new RegExp(`Token-costs ${s}`) })
    const list = page.getByRole('region', { name: /Notifications/ })
    await expect(job).toBeVisible()
    await expect(wake).toBeVisible()
    await expect(list.getByText(`Finished: ${word}`).first()).toBeVisible()

    for (const width of [412, 360]) {
      await page.setViewportSize({ width, height: 839 })
      expect(await widerThanScreen(page), `wider than ${width}px`).toEqual([])
      // Neither the window nor the part of the app the page scrolls in goes sideways.
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      expect(await page.getByRole('main').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      for (const section of await page.getByRole('main').locator('section').all()) {
        const box = (await section.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }

      // A title takes two lines at most, the line under it one; both are there in full to read.
      for (const [card, title] of [[job, jobTitle], [wake, chatTitle]] as const) {
        const heading = card.getByTitle(title, { exact: true })
        expect(await heading.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThanOrEqual(2.1)
        const under = card.locator('span.truncate')
        expect(await under.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
        await expect(under).toHaveAttribute('title', (await under.textContent())!)
      }
      // How long the job has been going and the way to all jobs are still on the screen.
      await expect(job.getByText(/running since/).locator('..')).toBeInViewport({ ratio: 1 })
      await expect(running.getByRole('link', { name: 'All jobs' })).toBeInViewport({ ratio: 1 })

      // The heading is whole: Mark all as read is only its icon here.
      const heading = list.getByRole('heading', { name: /Notifications/ }).locator('span').first()
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      expect((await list.getByRole('button', { name: 'Mark all as read' }).boundingBox())!.width).toBeLessThanOrEqual(44)

      // The kind chips are one row that scrolls sideways by itself.
      const chips = list.getByRole('group', { name: 'Kind' })
      expect(await chips.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
      expect(new Set(await chips.getByRole('button').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)))).size).toBe(1)
      await chips.getByRole('button', { name: /System/ }).scrollIntoViewIfNeeded()
      await expect(chips.getByRole('button', { name: /System/ })).toBeInViewport({ ratio: 0.9 })
      await chips.evaluate((el) => el.scrollTo({ left: 0 }))
    }

    // Longer words: in Russian the buttons under an approval don't fit side by side.
    await page.route('**/api/settings', async (route) => {
      const response = await route.fetch()
      const settings = await response.json()
      await route.fulfill({ response, json: { ...settings, general: { ...settings.general, language: 'ru' } } })
    })
    await page.route('**/api/approvals*', (route) => route.fulfill({
      json: [{
        id: '0190bbbb-0000-7000-8000-0000000000a1', run_id: '0190bbbb-0000-7000-8000-0000000000a2', kind: 'action',
        tool_name: 'delete_file', summary: `Delete ${word}`, conversation_id: chatId, conversation_title: chatTitle,
        created_at: new Date().toISOString(),
      }],
    }))
    await page.reload()
    await expect(page.getByRole('button', { name: 'Разрешить один раз' })).toBeVisible()
    expect(await widerThanScreen(page), 'wider than 360px in Russian').toEqual([])
  } finally {
    await computer?.remove()
    if (chatId) await page.request.delete(`/api/conversations/${chatId}`)
  }
})

test('the menu drawer opens, navigates and closes', async ({ page }) => {
  const seen = await recordAnimations(page)
  await login(page)
  // The desktop sidebar is hidden; the drawer holds the navigation.
  await expect(page.getByRole('link', { name: 'Files', exact: true })).toBeHidden()
  // With the tab bar on screen the top bar has no menu button: a swipe opens the menu.
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open menu' })).toHaveCount(0)
  await openMenu(page)
  const drawer = page.getByRole('dialog', { name: 'Menu' })
  await expect(drawer).toBeVisible()
  // Most of the menu is chats: Notifications and Settings are header icons, the pages one bar.
  const box = (await drawer.locator('aside').boundingBox())!
  const list = (await drawer.getByLabel('Chats', { exact: true }).boundingBox())!
  expect(list.height / box.height).toBeGreaterThan(0.55)
  await expect(drawer.getByRole('link', { name: 'Inbox' })).toBeVisible()
  await expect(drawer.getByRole('button', { name: /^Showing / })).toBeVisible()
  // The pages are under the chats, folded into a bar that opens as a card.
  await drawer.getByRole('button', { name: /^Pages/ }).click()
  await page.getByRole('dialog', { name: 'Pages' }).getByRole('link', { name: 'Files', exact: true }).click()
  await expect(page).toHaveURL(/\/files/)
  await expect(drawer).toBeHidden()

  // Closing slides it back out instead of making it vanish.
  await openMenu(page)
  await page.getByRole('button', { name: 'Close menu' }).click()
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden()
  expect(await seen()).toContain('drawer-out')

  // Dialogs are bottom sheets on a phone: they slide down when closed.
  await page.goto('/tasks')
  await page.getByRole('button', { name: 'New task' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await seen()).toEqual(expect.arrayContaining(['sheet-in', 'sheet-out']))
})

test('the pages bar grows into a card in the middle, and folds back', async ({ page }) => {
  await login(page)
  await page.goto('/tasks')
  await openMenu(page)
  const drawer = page.getByRole('dialog', { name: 'Menu' })
  // The bar says which page you are on.
  const bar = drawer.getByRole('button', { name: 'Pages, on Tasks' })
  await expect(bar).toBeVisible()

  await bar.click()
  const card = page.getByRole('dialog', { name: 'Pages' })
  await expect(card.getByRole('link')).toHaveCount(14)
  // Once grown, it sits in the middle of the screen, not in the menu.
  const view = page.viewportSize()!
  await expect.poll(async () => {
    const r = (await card.boundingBox())!
    return Math.abs(r.x + r.width / 2 - view.width / 2) + Math.abs(r.y + r.height / 2 - view.height / 2)
  }).toBeLessThan(4)
  await expect(card.getByRole('link', { name: 'Tasks', exact: true })).toHaveAttribute('aria-current', 'page')

  // Esc and a tap outside fold it back; the menu stays open.
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
  await expect(drawer).toBeVisible()
  await bar.click()
  await page.mouse.click(view.width - 8, 12)
  await expect(card).toBeHidden()
  await expect(drawer).toBeVisible()

  // Closed again before it has finished growing, a few times in a row: nothing is left
  // behind that would block the screen.
  for (const close of ['Escape', 'tap', 'Escape', 'tap']) {
    await bar.click()
    if (close === 'Escape') await page.keyboard.press('Escape')
    else await page.mouse.click(view.width - 8, 12)
    await expect(card).toHaveCount(0)
  }
  await expect(drawer).toBeVisible()

  // Tapping a page goes there and closes everything.
  await bar.click()
  await card.getByRole('link', { name: 'Calendar', exact: true }).click()
  await expect(page).toHaveURL(/\/calendar/)
  await expect(drawer).toBeHidden()
  await expect(card).toBeHidden()
})

test("a chat's menu low in the list is a sheet that fits on the screen", async ({ page }) => {
  await login(page)
  const ids: string[] = []
  try {
    // Enough chats that the last one sits at the bottom of the menu.
    for (let n = 0; n < 12; n++) {
      const c = (await (await page.request.post('/api/conversations', { data: { title: `E2E sheet ${n}` } })).json()) as { id: string }
      ids.push(c.id)
    }
    await page.goto('/tasks')
    await openMenu(page)
    const drawer = page.getByRole('dialog', { name: 'Menu' })
    const last = drawer.getByRole('button', { name: /^Actions for / }).last()
    await last.scrollIntoViewIfNeeded()
    await last.click()
    const sheet = page.getByRole('dialog', { name: /^Actions for / })
    await expect(sheet.getByRole('button', { name: 'Delete' })).toBeVisible()
    // Every action is on the screen, the last one included.
    const view = page.viewportSize()!
    await expect.poll(async () => {
      const r = (await sheet.boundingBox())!
      return r.y >= 0 && Math.round(r.y + r.height) <= view.height && r.x >= 0 && Math.round(r.x + r.width) <= view.width
    }).toBe(true)
    await expect(sheet.getByRole('button', { name: 'Delete' })).toBeInViewport()
    // A tap above it puts it away; the menu stays.
    await page.mouse.click(view.width / 2, 20)
    await expect(sheet).toBeHidden()
    await expect(drawer).toBeVisible()
  } finally {
    for (const id of ids) await page.request.delete(`/api/conversations/${id}`)
  }
})

/** A quick one-finger swipe along a horizontal line, as real touch events. */
async function swipe(page: Page, fromX: number, toX: number, y: number) {
  const cdp = await page.context().newCDPSession(page)
  const at = (x: number) => ({ touchPoints: [{ x, y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(fromX) })
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(fromX + (toX - fromX) * part) })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

/** A finger that goes down at (x, fromY) and moves straight to toY before it lifts. */
async function pull(page: Page, x: number, fromY: number, toY: number) {
  const cdp = await page.context().newCDPSession(page)
  const at = (y: number) => ({ touchPoints: [{ x, y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', ...at(fromY) })
  for (const part of [0.25, 0.5, 0.75, 1]) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', ...at(fromY + (toY - fromY) * part) })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.detach()
}

test('a bottom sheet pulls down to close, and back closes what is open instead of leaving the page', async ({ page }) => {
  // The device's own back gesture reaches the app through CloseWatcher, which a test cannot
  // press. Without it the app keeps a history entry while something is open: that is what
  // going back in the browser's history exercises here.
  await page.addInitScript(() => {
    ;(window as unknown as { CloseWatcher?: unknown }).CloseWatcher = undefined
  })
  await login(page)
  await page.goto('/tasks')
  const more = page.getByRole('dialog', { name: 'More' })
  const openMore = async () => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).tap()
    await expect(more).toBeVisible()
    // Once it has slid in.
    await more.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  }

  // Pulled down by its bar, the sheet goes away.
  await openMore()
  const box = (await more.boundingBox())!
  await pull(page, box.x + box.width / 2, box.y + 10, box.y + 260)
  await expect(more).toBeHidden()

  // Back closes it, and the page stays.
  await openMore()
  await page.goBack()
  await expect(more).toBeHidden()
  await expect(page).toHaveURL(/\/tasks$/)

  // The menu drawer too.
  await openMenu(page)
  await page.goBack()
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeHidden()
  await expect(page).toHaveURL(/\/tasks$/)

  // A page opened from the sheet: back returns to where the sheet was opened, in one step.
  await openMore()
  await more.getByRole('link', { name: 'Projects', exact: true }).tap()
  await expect(page).toHaveURL(/\/projects$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(more).toBeHidden()
})

test('swiping opens and closes the menu, but not from a text field', async ({ page }) => {
  await login(page)
  await page.goto('/tasks')
  const drawer = page.getByRole('dialog', { name: 'Menu' })
  const field = await page.getByLabel('Add a task').boundingBox()

  // Starting on a text field moves the cursor there, not the menu.
  await swipe(page, field!.x + 20, field!.x + 260, field!.y + field!.height / 2)
  await expect(drawer).toBeHidden()
  // Scrolling down the page is not a swipe either.
  await swipe(page, 200, 200, 600)
  await expect(drawer).toBeHidden()

  await swipe(page, 60, 320, 600)
  await expect(drawer).toBeVisible()
  await swipe(page, 300, 40, 600)
  await expect(drawer).toBeHidden()
})

test('adding models: capability tags are behind one button per model', async ({ page }) => {
  await login(page)
  await fakeModels(page.request) // skips without the fake provider
  await page.goto('/settings/providers')
  const card = page.locator('div.rounded-card').filter({ has: page.getByRole('heading', { name: 'Fake models' }) }).first()
  await card.getByRole('button', { name: 'Add models' }).click()
  const dialog = page.getByRole('dialog')
  const model = dialog.getByRole('checkbox', { name: /Echo with reasoning/ })
  await expect(model).toBeVisible()
  const wasChecked = await model.isChecked()
  // The tags are not in the row; the name has the room.
  await expect(dialog.getByText('Reasoning', { exact: true })).toBeHidden()
  await dialog.getByRole('button', { name: 'What Echo with reasoning can do' }).click()
  // Counted in the tags' popover only: the page behind the dialog may list a model with
  // the same tag (another test imports the fake reasoning model).
  const tags = page.locator('[data-radix-popper-content-wrapper]').getByText('Reasoning', { exact: true }).filter({ visible: true })
  await expect(tags).toHaveCount(1)
  // Looking at the tags does not tick the model.
  expect(await model.isChecked()).toBe(wasChecked)
  // Scrolling the list puts the tags away instead of dragging them along.
  await dialog.locator('.overflow-y-auto').last().evaluate((list) => {
    list.style.maxHeight = '120px' // short enough to scroll with only a few models
    list.scrollTop = 40
  })
  await expect(tags).toHaveCount(0)
})

test('model dropdowns fit the screen, also with a long model name', async ({ page }) => {
  await login(page)
  const fake = (await fakeModels(page.request)).echo // skips without the fake provider
  const all = (await (await page.request.get('/api/models')).json()) as { id: string; provider_id: string }[]
  const providerId = all.find((m) => m.id === fake)!.provider_id
  const long = `DeepSeek: DeepSeek Flash Latest With A Long Name ${Math.random().toString(36).slice(2, 6)}`
  const created = await page.request.post('/api/models', {
    data: { provider_id: providerId, model_key: `e2e-long-${Date.now()}`, display_name: long },
  })
  expect(created.ok()).toBe(true)
  const model = (await created.json()) as { id: string }
  try {
    await page.goto('/settings/providers')
    // Chosen in the form (not saved): the field shows the long name, shortened to fit.
    const titles = page.getByRole('combobox', { name: 'Titles' })
    await titles.click()
    await page.getByRole('option', { name: new RegExp(long) }).click()
    await expect(titles).toContainText('DeepSeek')
    const width = page.viewportSize()!.width
    for (const box of await page.getByRole('combobox').all()) {
      const r = (await box.boundingBox())!
      expect(r.x + r.width, `${await box.getAttribute('aria-label')} reaches past the screen`).toBeLessThanOrEqual(width)
    }
  } finally {
    await page.request.delete(`/api/models/${model.id}`)
  }
})

test('on a phone you sign out under Settings > General', async ({ page }) => {
  await login(page)
  await page.goto('/settings/general')
  const current = page.locator('div').filter({ hasText: 'This browser' }).filter({ has: page.getByRole('button', { name: 'Sign out' }) }).last()
  await current.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
})

test('settings is a list of sections with a way back', async ({ page }) => {
  await login(page)
  await page.goto('/settings')
  await page.getByRole('link', { name: 'Appearance' }).click()
  await expect(page).toHaveURL(/\/settings\/appearance/)
  await expect(page.getByText('Accent color')).toBeVisible()
  // The way back is the chevron before the section's name in the top bar.
  await page.getByRole('link', { name: 'Back to Settings' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByRole('link', { name: 'Providers & Models' })).toBeVisible()
})

test('files: open a file full screen, go back, and use the row menu', async ({ page }) => {
  await login(page)
  const folder = `e2e-m-${Date.now()}`
  try {
    await page.goto('/files')
    await page.getByRole('button', { name: 'Folder', exact: true }).click()
    await answerPrompt(page, folder)
    await page.getByRole('button', { name: folder, exact: true }).click()
    await page.getByRole('button', { name: 'File', exact: true }).click()
    await answerPrompt(page, 'note.md')
    // The editor takes the whole screen; the list is hidden until you go back.
    await expect(page.locator('.cm-content')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Upload', exact: true })).toBeHidden()
    await page.getByRole('button', { name: 'Close' }).click()
    await expect(page.getByRole('button', { name: 'note.md', exact: true })).toBeVisible()

    // Touch screens have no hover, so row actions live in a "⋯" menu.
    await page.getByRole('button', { name: 'Actions for note.md' }).click()
    await page.getByRole('button', { name: 'Move to trash' }).click()
    await confirmWith(page, 'Move to trash')
    await expect(page.getByRole('button', { name: 'note.md', exact: true })).toHaveCount(0)
  } finally {
    await page.request.post('/api/files/trash', { data: { path: folder } })
    const trash = (await (await page.request.get('/api/files/trash')).json()) as { id: string; original_path: string }[]
    for (const item of trash.filter((t) => t.original_path.startsWith(folder))) {
      await page.request.delete(`/api/files/trash/${item.id}`)
    }
  }
})

test('a document on a phone: small bars, one row of formatting, the panel slides in', async ({ page }) => {
  await login(page)
  const title = `E2E phone doc ${Math.random().toString(36).slice(2, 8)}`
  const doc = (await (await page.request.post('/api/documents', { data: { title } })).json()) as { id: string; path: string }
  try {
    // The list: what is shown (Uncategorized, a project, All) is a line under the title, not a row of its own.
    await page.goto('/documents')
    const bar = page.locator('#main-column > header')
    await expect(bar.getByRole('button', { name: /^Showing / })).toBeVisible()
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(48)

    await page.goto(`/documents/${doc.id}`)
    const editor = page.getByLabel('Document text')
    await expect(editor.getByRole('heading', { name: title })).toBeVisible()
    // The app's top bar makes way for the document's own header.
    await expect(page.locator('#main-column > header')).toBeHidden()
    await expect(page.getByRole('link', { name: 'All documents' })).toBeVisible()
    // The formatting buttons are one row, and the text starts in the top fifth of the screen.
    const toolbar = page.getByRole('toolbar', { name: 'Formatting' })
    expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(56)
    expect((await editor.boundingBox())!.y).toBeLessThan(page.viewportSize()!.height * 0.2)
    // What is not in the row is one tap away.
    await toolbar.getByRole('button', { name: 'Lists and blocks' }).tap()
    const blocks = page.getByRole('group', { name: 'Lists and blocks' })
    await expect(blocks.getByRole('button', { name: 'Checklist' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(blocks).toHaveCount(0)

    // The outline, details and chat slide in over the text.
    await page.getByRole('button', { name: 'Outline, details and chat' }).tap()
    const panel = page.getByRole('dialog', { name: 'About this document' })
    await expect(panel.getByRole('tab', { name: /^Outline/ })).toBeVisible()
    await panel.getByRole('tab', { name: 'Chat' }).tap()
    await expect(panel.getByPlaceholder('Ask for a change…')).toBeVisible()
    await panel.getByRole('button', { name: 'Close' }).tap()
    await expect(panel).toHaveCount(0)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  } finally {
    await page.request.delete(`/api/documents/${doc.id}`).catch(() => undefined)
    const trash = (await (await page.request.get('/api/files/trash')).json()) as { id: string; original_path: string }[]
    for (const item of trash.filter((t) => t.original_path === doc.path)) await page.request.delete(`/api/files/trash/${item.id}`)
  }
})

test('calendar on a phone: month with dots and the chosen day listed, + adds to that day', async ({ page }) => {
  await login(page)
  const title = `E2E phone event ${Math.random().toString(36).slice(2, 8)}`
  const pad = (n: number) => String(n).padStart(2, '0')
  const d = new Date()
  const today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  try {
    await page.goto('/calendar')
    const views = page.getByRole('radiogroup', { name: 'View' })
    // Phones start in the agenda; "Week" is three days.
    await expect(views.getByRole('radio', { name: 'Agenda' })).toHaveAttribute('aria-checked', 'true')
    await expect(views.getByRole('radio', { name: '3 days' })).toBeVisible()
    await views.getByRole('radio', { name: 'Month' }).click()
    // The month's name is whole in the top bar (it used to be cut off beside the buttons).
    const heading = page.locator('#main-column > header').getByRole('heading', { level: 1 })
    await expect(heading).toHaveText(/\d{4}/)
    expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)

    // Today is chosen; "+" adds an event to the chosen day.
    const dayList = page.getByRole('region', { name: /^On / })
    await expect(dayList).toContainText('Nothing planned')
    await page.getByRole('button', { name: 'New event' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Title').fill(title)
    await dialog.getByRole('button', { name: 'Add event' }).click()
    await expect(dialog).toHaveCount(0)
    // It is listed under the grid, and today has a dot instead of cut-off text.
    await expect(dayList.getByRole('button', { name: new RegExp(title) })).toBeVisible()
    await expect(page.locator('.fc').getByText(title)).toHaveCount(0)
    await expect(page.locator(`.fc [data-date="${today}"]`).getByLabel('1 planned')).toBeVisible()
    // Tapping another day shows that day instead.
    await page.locator('.fc-day-future').first().click()
    await expect(dayList.getByRole('button', { name: new RegExp(title) })).toHaveCount(0)

    // The agenda lists it too; nothing scrolls sideways.
    await views.getByRole('radio', { name: 'Agenda' }).click()
    await expect(page.locator('.fc').getByText(title)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  } finally {
    const start = new Date(Date.now() - 2 * 86_400_000).toISOString()
    const end = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const found = (await (await page.request.get(`/api/calendar/events?start=${start}&end=${end}`)).json()) as { title: string; event_id: string }[]
    for (const o of found.filter((x) => x.title === title)) await page.request.delete(`/api/calendar/events/${o.event_id}`)
  }
})

test('chat on a phone: send with the button, Enter adds a new line', async ({ page }) => {
  await login(page)
  const models = await fakeModels(page.request)
  await page.goto('/') // the start page may be Home
  await openMessageBox(page)
  await page.getByRole('radio', { name: 'Chat' }).click()
  await pickModel(page, models.echo)
  const box = page.getByPlaceholder('Message the assistant…')
  // The message box only scrolls once the text is taller than the box can grow.
  const scrolls = () => box.evaluate((el) => getComputedStyle(el).overflowY)
  expect(await scrolls()).toBe('hidden')
  await box.fill('a line\n'.repeat(20))
  expect(await scrolls()).toBe('auto')
  await box.fill('first line')
  await box.press('Enter')
  await box.pressSequentially('second line')
  await expect(box).toHaveValue('first line\nsecond line')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText(/You said: first line/)).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

  // A chat longer than the screen scrolls inside its own area; the window itself never
  // does (there was empty space to scroll into under the message box).
  for (const n of [1, 2, 3, 4, 5]) {
    await box.fill(`message ${n} ${'with some more words '.repeat(8)}`)
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByText(`You said: message ${n}`, { exact: false })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: 'Regenerate' })).toBeVisible()
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0)
})

test('chat on a phone: "Paste an image" in the + menu attaches the image on the clipboard', async ({ page, context, baseURL }) => {
  // Chrome on Android offers no "Paste" for an image in a text box; the menu reads it.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseURL!).origin })
  await login(page)
  const models = await fakeModels(page.request)
  await page.goto('/')
  await openMessageBox(page)
  await page.getByRole('radio', { name: 'Chat' }).click()
  await pickModel(page, models.echo)
  await page.bringToFront() // the clipboard is only for a focused page
  await page.evaluate(async () => {
    // A 1x1 PNG drawn on a canvas: the clipboard takes only images the browser can decode.
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const blob = await new Promise<Blob>((ok) => canvas.toBlob((b) => ok(b!), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })
  await page.getByRole('button', { name: 'Add to the message' }).click()
  await page.getByRole('button', { name: /Paste an image/ }).click()
  await expect(page.getByText(/^Pasted image \d\d\.\d\d\.\d\d\.png$/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
})

test('installable: manifest, icons and a service worker that never caches /api', async ({ page, context }) => {
  const manifest = await page.request.get('/manifest.webmanifest')
  expect(manifest.ok()).toBeTruthy()
  expect(manifest.headers()['content-type']).toContain('application/manifest+json')
  const data = (await manifest.json()) as { display: string; icons: { src: string; purpose?: string }[] }
  expect(data.display).toBe('standalone')
  expect(data.icons.some((i) => i.purpose === 'maskable')).toBeTruthy()
  for (const icon of data.icons) expect((await page.request.get(icon.src)).ok()).toBeTruthy()
  expect((await page.request.get('/sw.js')).headers()['cache-control']).toBe('no-cache')

  await login(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload() // now controlled by the service worker
  await expect(page.locator('#main-column')).toBeVisible()
  await page.goto('/settings/general')
  await page.waitForLoadState('networkidle')
  const cached = await page.evaluate(async () => {
    const urls: string[] = []
    for (const key of await caches.keys()) {
      for (const request of await (await caches.open(key)).keys()) urls.push(new URL(request.url).pathname)
    }
    return urls
  })
  expect(cached.length).toBeGreaterThan(0)
  expect(cached.filter((u) => u.startsWith('/api/'))).toEqual([])

  // Server unreachable: a friendly offline page instead of the browser's error.
  await context.setOffline(true)
  try {
    await page.goto('/files').catch(() => undefined)
    await expect(page.getByRole('heading', { name: "Can't reach Anemo" })).toBeVisible()
  } finally {
    await context.setOffline(false)
  }
})

test('the Island sits in the top bar, at the right where that end is free, and plays and pauses', async ({ page, baseURL }) => {
  await ignoreAppEvents(page)
  await login(page)
  try {
    await startMusic(page, baseURL!)
    const island = page.getByTestId('island')
    const bar = page.locator('#main-column > header')
    const title = bar.getByRole('heading', { level: 1 })
    const width = page.viewportSize()!.width
    await expect(island).toHaveAttribute('data-mode', 'compact', { timeout: 10_000 })
    // (once its change of shape has settled)
    await expect.poll(async () => Math.round((await island.boundingBox())!.height)).toBeLessThanOrEqual(36)
    expect((await island.boundingBox())!.y + (await island.boundingBox())!.height).toBeLessThanOrEqual(48)

    // The Inbox has no buttons at the right of its bar: the Island moves there, and the
    // title and the line under it have the room (it is still playing).
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Inbox/ }).tap()
    await expect(title).toHaveText('Inbox')
    await expect.poll(async () => {
      const pill = (await island.boundingBox())!
      return Math.round(width - (pill.x + pill.width))
    }).toBeLessThanOrEqual(16)
    const atRight = (await island.boundingBox())!
    const heading = (await title.boundingBox())!
    expect(heading.x + heading.width).toBeLessThanOrEqual(atRight.x)
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)

    // Tasks has buttons there: the Island stays in the middle.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).tap()
    await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Tasks', exact: true }).tap()
    await expect(title).toHaveText('Tasks')
    await expect.poll(async () => {
      const pill = (await island.boundingBox())!
      return Math.abs(Math.round(pill.x + pill.width / 2 - width / 2))
    }).toBeLessThanOrEqual(2)
    await expect(island).toHaveAttribute('data-mode', 'compact', { timeout: 10_000 })
    // On a phone the Trash is not in the bar, where it ran under the Island, but beside the view switch.
    await expect(bar.getByRole('button', { name: 'Trash' })).toHaveCount(0)
    await expect(page.getByRole('main').getByRole('button', { name: 'Trash' })).toBeVisible()
    await island.getByRole('button', { name: /Show controls/ }).tap()
    await island.getByRole('button', { name: 'Pause music' }).tap()
    await expect(island.getByRole('button', { name: 'Play music' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  } finally {
    await removeTrack(page, baseURL!)
  }
})

test('Home on a phone: the saved layout in one column, what matters today first', async ({ page }) => {
  await login(page)
  await useHomeLayout()
  const before = (await (await page.request.get('/api/settings')).json()).home
  const layout = [
    { id: 'music', w: 2, h: 1, hidden: false, pinned: false, options: {} },
    { id: 'tasks', w: 3, h: 2, hidden: false, pinned: false, options: {} },
    { id: 'focus', w: 1, h: 2, hidden: false, pinned: false, options: {} },
    { id: 'today', w: 1, h: 1, hidden: true, pinned: false, options: {} },
  ]
  try {
    await page.request.put('/api/settings/home', { data: { layout, mobile_layout: [] } })
    await page.goto('/home')
    await expect(page.locator('[data-widget="music"]')).toBeVisible()
    const widgets = page.locator('[data-widget]')
    const ids = await widgets.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.widget))
    // Until Home is arranged on the phone: the wider screens' widgets (Today stays hidden), the
    // daily ones first ("Needs you" only shows when something needs you), then the rest in their order.
    expect(ids.filter((id) => id !== 'needs').slice(0, 5)).toEqual(['daily', 'upcoming', 'music', 'tasks', 'focus'])
    expect(ids).not.toContain('today')
    // One column: every widget starts at the same x and spans the width.
    const boxes = await widgets.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [Math.round(r.x), Math.round(r.width)]))
    expect(new Set(boxes.map(([x]) => x)).size).toBe(1)
    expect(new Set(boxes.map(([, w]) => w)).size).toBe(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  } finally {
    await page.request.put('/api/settings/home', { data: before })
  }
})

test('Home on a phone: one compact header, Needs you as chips, empty widgets folded to a line', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await useHomeLayout()
  const before = (await (await page.request.get('/api/settings')).json()).home
  // A project of its own, so the counts are this test's: 3 overdue tasks and nothing coming up.
  const project = await (await page.request.post('/api/projects', { data: { name: `Phone home ${Date.now()}` } })).json() as { id: string }
  const day = (by: number) => new Date(Date.now() + by * 86_400_000).toLocaleDateString('sv-SE')
  const tasks: string[] = []
  // Memory suggestions and the update notice come from elsewhere: as on Artem's phone.
  await page.route('**/api/memories/summary', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), pending: 9 } })
  })
  await page.route('**/api/updates', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), whats_new: { from_commit: 'a1b2c3d', to_commit: 'e4f5a6b', changes: [] } } })
  })
  try {
    for (const by of [-3, -2, -1]) {
      const task = await (await page.request.post('/api/tasks', { data: { title: `Overdue ${by}`, due_date: day(by), project_id: project.id } })).json() as { id: string }
      tasks.push(task.id)
    }
    await page.request.put('/api/settings/home', { data: { layout: [], mobile_layout: [] } })
    await page.evaluate((id) => localStorage.setItem('anemo-project', JSON.stringify({ state: { projectId: id, view: 'uncategorized' }, version: 0 })), project.id)
    await page.goto('/home')

    // The greeting and the date are the page's title, in the top bar.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^Good (morning|afternoon|evening) · \S/)
    // Needs you: a chip per kind, each with its own count (no badge that counts rows).
    const needs = page.getByRole('list', { name: 'Needs you' })
    await expect(needs.getByRole('link', { name: '3 overdue' })).toHaveAttribute('href', '/tasks')
    await expect(needs.getByRole('link', { name: '9 memories' })).toBeVisible()
    await expect(needs.getByRole('link', { name: 'Updated' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Keep showing when there is nothing|Hide when there is nothing/ })).toHaveCount(0)
    // It comes first and starts right under the top bar.
    const first = page.locator('[data-widget]').first()
    await expect(first).toHaveAttribute('data-widget', 'needs')
    expect((await first.boundingBox())!.y).toBeLessThan(120)

    // Nothing coming up: Upcoming is one line that leads to the calendar.
    const upcoming = page.locator('[data-widget="upcoming"]')
    await expect(upcoming.getByRole('link', { name: /Upcoming.*Nothing coming up after today/ })).toHaveAttribute('href', '/calendar')
    expect((await upcoming.boundingBox())!.height).toBeLessThan(60)

    // The daily note: one field; the day is a button by the title that opens the arrows.
    const daily = page.locator('[data-widget="daily"]')
    await expect(daily.getByPlaceholder('Add a note…')).toBeVisible()
    await expect(daily.getByText('Nothing noted yet.', { exact: false })).toHaveCount(0)
    await expect(daily.getByRole('group', { name: 'Day' })).toHaveCount(0)
    await daily.getByRole('button', { name: 'Today' }).tap()
    await expect(daily.getByRole('button', { name: 'Previous day' })).toBeVisible()

    // Editing the layout shows every widget whole again.
    await page.getByRole('button', { name: 'Edit layout' }).tap()
    await expect(upcoming.getByText('Nothing coming up after today.')).toBeVisible()
    await expect(upcoming.getByTestId('folded-widget')).toHaveCount(0)
    await page.getByRole('button', { name: 'Done' }).tap()

    // The tab bar: slim, with New chat as one of the tabs.
    const bar = page.getByRole('navigation', { name: 'Main' })
    expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(60)
    await expect(bar.getByRole('link', { name: 'New chat' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  } finally {
    await page.evaluate(() => localStorage.removeItem('anemo-project'))
    for (const id of tasks) await page.request.delete(`/api/tasks/${id}`)
    await page.request.delete(`/api/projects/${project.id}`)
    await page.request.put('/api/settings/home', { data: before })
  }
})

test('Home on a phone: a daily note is moved with a long press and drag, and deleted from its long-press menu', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await useHomeLayout()
  const before = (await (await page.request.get('/api/settings')).json()).home
  // A project of its own, so the note is this test's.
  const project = await (await page.request.post('/api/projects', { data: { name: `Phone notes ${Date.now()}` } })).json() as { id: string }
  try {
    const note = await (await page.request.get(`/api/daily-notes/today?project_id=${project.id}`)).json() as { date: string; heading: string }
    const put = await page.request.put(`/api/daily-notes/${note.date}?project_id=${project.id}`, {
      data: { content: `# ${note.heading}\n\n- [ ] Alpha\n- [ ] Bravo\n- [ ] Charlie\n`, base_hash: null },
    })
    expect(put.ok(), await put.text()).toBe(true)
    await page.request.put('/api/settings/home', { data: { layout: [], mobile_layout: [] } })
    await page.evaluate((id) => localStorage.setItem('anemo-project', JSON.stringify({ state: { projectId: id, view: 'uncategorized' }, version: 0 })), project.id)
    await page.goto('/home')

    const daily = page.locator('[data-widget="daily"]')
    const lines = daily.getByTestId('daily-note')
    const order = () => lines.evaluateAll((els) => els.map((e) => e.textContent?.trim()))
    await expect(lines).toHaveCount(3)
    // Just the box and the text: no grip, no ×.
    await expect(daily.getByRole('button', { name: /^Move “/ })).toHaveCount(0)
    await expect(daily.getByRole('button', { name: /^Delete “/ })).toHaveCount(0)
    await daily.scrollIntoViewIfNeeded()

    const cdp = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const centre = async (text: string) => {
      const box = (await lines.filter({ hasText: text }).boundingBox())!
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.y }
    }

    // Long-press Charlie, then drag it above Alpha.
    const from = await centre('Charlie')
    const to = await centre('Alpha')
    await touch('touchStart', from.x, from.y)
    await page.waitForTimeout(450)
    await expect(lines.filter({ hasText: 'Charlie' })).toHaveAttribute('data-lifted', 'true')
    for (let i = 1; i <= 12; i++) {
      await touch('touchMove', from.x, from.y + ((to.top - 4 - from.y) * i) / 12)
      await page.waitForTimeout(30)
    }
    await touch('touchEnd', from.x, to.top - 4)
    await expect.poll(order).toEqual(['Charlie', 'Alpha', 'Bravo'])
    await expect.poll(async () => {
      const saved = await (await page.request.get(`/api/daily-notes/today?project_id=${project.id}`)).json() as { document: { content: string } | null }
      return saved.document?.content.match(/- \[ \] \w+/g)
    }).toEqual(['- [ ] Charlie', '- [ ] Alpha', '- [ ] Bravo'])

    // Long-press Bravo and let go: its menu. Delete it.
    const bravo = await centre('Bravo')
    await touch('touchStart', bravo.x, bravo.y)
    await page.waitForTimeout(450)
    await touch('touchEnd', bravo.x, bravo.y)
    const menu = page.getByRole('dialog', { name: 'Actions for “Bravo”' })
    await expect(menu).toBeVisible()
    // The release opened the menu and nothing else: no edit field.
    await expect(daily.getByRole('textbox', { name: 'Edit “Bravo”' })).toHaveCount(0)
    await menu.getByRole('button', { name: 'Delete' }).tap()
    await expect.poll(order).toEqual(['Charlie', 'Alpha'])

    // A short tap still edits.
    await lines.filter({ hasText: 'Alpha' }).getByRole('button', { name: 'Alpha', exact: true }).tap()
    await expect(daily.getByRole('textbox', { name: 'Edit “Alpha”' })).toBeVisible()
  } finally {
    await page.evaluate(() => localStorage.removeItem('anemo-project'))
    await page.request.delete(`/api/projects/${project.id}`)
    await page.request.put('/api/settings/home', { data: before })
  }
})

test('a touch screen gets no keyboard shortcut sheet', async ({ page }) => {
  await login(page)
  await page.goto('/settings/general')
  await expect(page.getByRole('button', { name: 'Sign out' }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Show keyboard shortcuts' })).toHaveCount(0)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0)
})
