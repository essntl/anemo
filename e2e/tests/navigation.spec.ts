import { expect, type Page, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * The desktop shell of spec 28 §2: the rail, the launcher ("All"), G then a letter,
 * Ctrl+1…9, the Chats panel (Ctrl+\) and the project chip per page. Dragging a tile onto
 * the rail changes the rail for every test running at the same time, so it is covered by
 * the unit tests (Rail.test.tsx, Launcher.test.tsx) instead.
 */

signOutAfterEach()

const rail = (page: Page) => page.getByRole('navigation', { name: 'Places' })

/** The focus on the rail, so single keys reach the app (not a message box a page may focus as it loads). */
async function focusRail(page: Page) {
  await rail(page).getByRole('link').first().focus()
}

test('the rail lists the pinned places in order, with the Inbox count, and leads to them', async ({ page }) => {
  // A count to show: the Inbox summary says there are unread notifications.
  await page.route('**/api/notifications/summary', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), unread: 42 } })
  })
  await login(page)
  await page.goto('/home')
  const links = rail(page).getByRole('link')
  await expect(links).toHaveCount(7)
  expect(await links.evaluateAll((els) => els.map((el) => el.getAttribute('title')))).toEqual(['Home', 'Inbox', 'Chats', 'Tasks', 'Calendar', 'Documents', 'Code'])
  await expect(rail(page).getByRole('link', { name: /Inbox/ }).getByTitle(/42 unread/)).toBeVisible()

  // The place you are on is marked; a new chat and a conversation are Chats.
  await expect(rail(page).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
  await rail(page).getByRole('link', { name: 'Tasks' }).click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(rail(page).getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page')
  await page.goto('/')
  await expect(rail(page).getByRole('link', { name: 'Chats' })).toHaveAttribute('aria-current', 'page')
  // A summary request still in flight must not outlive the test (it failed the next one).
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('the launcher opens from All, its tiles lead to pages, and Recent holds a chat just opened', async ({ page }) => {
  await login(page)
  const title = `E2E recent ${Math.random().toString(36).slice(2, 8)}`
  const chat = (await (await page.request.post('/api/conversations', { data: {} })).json()) as { id: string }
  await page.request.patch(`/api/conversations/${chat.id}`, { data: { title } })
  try {
    await page.goto(`/c/${chat.id}`)
    await expect(page.getByText(title).first()).toBeVisible()

    await rail(page).getByRole('button', { name: 'All pages' }).click()
    const launcher = page.getByTestId('launcher')
    await expect(launcher).toBeVisible()
    // The groups, a pin on the pages that are on the rail, and the G letters.
    await expect(launcher.getByRole('region', { name: 'Work' }).getByRole('link', { name: 'Tasks' })).toHaveAttribute('data-pinned', 'true')
    await expect(launcher.getByRole('region', { name: 'Work' }).getByRole('link', { name: 'Files' })).not.toHaveAttribute('data-pinned', 'true')
    await expect(launcher.getByRole('region', { name: 'Agents' }).getByRole('link', { name: 'Automations' })).toContainText('g a')
    await expect(launcher.getByRole('region', { name: 'Recent' }).getByRole('link', { name: new RegExp(title) })).toBeVisible()

    await launcher.getByRole('link', { name: 'Files' }).click()
    await expect(page).toHaveURL(/\/files$/)
    await expect(launcher).toHaveCount(0)

    // Recent leads back to the chat.
    await rail(page).getByRole('button', { name: 'All pages' }).click()
    await page.getByTestId('launcher').getByRole('region', { name: 'Recent' }).getByRole('link', { name: new RegExp(title) }).click()
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}$`))

    // Typing in its search field goes on in the Ctrl+K search.
    await rail(page).getByRole('button', { name: 'All pages' }).click()
    await page.getByTestId('launcher').getByRole('textbox', { name: 'Search' }).fill('calen')
    const search = page.getByRole('combobox', { name: 'Search' })
    await expect(search).toHaveValue('calen')
    await expect(page.getByRole('option', { name: 'Calendar' })).toBeVisible()
    await page.keyboard.press('Escape')
  } finally {
    await page.request.delete(`/api/conversations/${chat.id}`)
  }
})

test('G then a letter jumps to a page, and Ctrl and a digit to a place on the rail', async ({ page }) => {
  await login(page)
  await page.goto('/home')
  await expect(rail(page).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
  await focusRail(page)
  await page.keyboard.press('g')
  await page.keyboard.press('t')
  await expect(page).toHaveURL(/\/tasks$/)
  await focusRail(page)
  await page.keyboard.press('g')
  await page.keyboard.press('s')
  // Settings opens its first section: wait for that redirect before the next keys.
  await expect(page).toHaveURL(/\/settings\/general/)
  await expect(page.getByRole('heading', { name: 'General' }).first()).toBeVisible()
  await focusRail(page)
  await page.keyboard.press('g')
  await page.keyboard.press('k')
  await expect(page).toHaveURL(/\/code/)
  // The fifth place on the rail: Calendar.
  await page.keyboard.press('Control+5')
  await expect(page).toHaveURL(/\/calendar/)
  // The shortcut sheet lists them.
  await focusRail(page)
  await page.keyboard.press('Shift+?')
  const sheet = page.getByTestId('shortcut-sheet')
  await expect(sheet.getByRole('region', { name: 'Go to (G, then a letter)' })).toContainText('Tasks')
})

test('Ctrl+\\ hides and shows the Chats panel; tapping Chats again brings it back', async ({ page }) => {
  await login(page)
  await page.goto('/')
  const panel = page.getByTestId('context-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Chats' })).toBeVisible()
  await page.keyboard.press('Control+Backslash')
  await expect(panel).toHaveCount(0)
  await page.keyboard.press('Control+Backslash')
  await expect(panel).toBeVisible()
  // Hidden, then the Chats place tapped while on it: the panel is back, the page stays.
  await page.keyboard.press('Control+Backslash')
  await expect(panel).toHaveCount(0)
  await rail(page).getByRole('link', { name: 'Chats' }).click()
  await expect(panel).toBeVisible()
  await expect(page).toHaveURL(/\/$/)
  // Places without a panel have none.
  await rail(page).getByRole('link', { name: 'Tasks' }).click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(panel).toHaveCount(0)
})

test('the project chip leads the page's chips, starts at All projects, and each page keeps its own', async ({ page }) => {
  await login(page)
  // The first of the page's filter chips, at the top of the page (spec 28 §1, A3).
  const header = page.getByRole('main').getByRole('group', { name: 'Filters' })
  await page.goto('/tasks')
  const chip = header.getByRole('button', { name: /^Showing / })
  await expect(chip).toHaveAccessibleName('Showing All projects')
  await chip.click()
  await page.getByRole('menuitemradio', { name: 'Uncategorized' }).click()
  await expect(chip).toHaveAccessibleName('Showing Uncategorized')
  // Documents has its own choice, still All projects.
  await rail(page).getByRole('link', { name: 'Docs', exact: true }).click()
  await expect(page).toHaveURL(/\/documents/)
  await expect(header.getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing All projects')
  // Back on Tasks, its choice is kept.
  await rail(page).getByRole('link', { name: 'Tasks' }).click()
  await expect(header.getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing Uncategorized')
})
