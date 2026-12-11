import { expect, type Page, test } from '@playwright/test'
import { FakeComputer, jobId } from './fakeDevice'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * The desktop shell of spec 28 §2: the rail, the launcher ("All"), G then a letter,
 * Ctrl+1…9, the Chats panel (Ctrl+\) and the project chip per page. Dragging a tile onto
 * the rail changes the rail for every test running at the same time, so it is covered by
 * the unit tests (Rail.test.tsx, Launcher.test.tsx) instead.
 *
 * A tablet (spec 28 §4): upright (820 x 1180) the places with a list show the list until an
 * item is opened, then the item with a way back; on its side (1180 x 820) the list sits
 * beside the page.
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
  await expect(links).toHaveCount(6)
  expect(await links.evaluateAll((els) => els.map((el) => el.getAttribute('title')))).toEqual(['Home', 'Inbox', 'Chats', 'Tasks', 'Documents', 'Code'])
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

    await launcher.getByRole('link', { name: 'Files', exact: true }).click()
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
  // The fifth place on the rail: Documents.
  await page.keyboard.press('Control+5')
  await expect(page).toHaveURL(/\/documents/)
  // The shortcut sheet lists them.
  await focusRail(page)
  await page.keyboard.press('Shift+?')
  const sheet = page.getByTestId('shortcut-sheet')
  await expect(sheet.getByRole('region', { name: 'Go to (G, then a letter)' })).toContainText('Tasks')
})

test('New chat shows recent chats only when the sidebar is out of view', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  const chat = await (await page.request.post('/api/conversations', { data: {} })).json() as { id: string }
  try {
    const title = `Layout ${Date.now()}`
    await page.request.patch(`/api/conversations/${chat.id}`, { data: { title } })
    await page.goto('/')
    const panel = page.getByTestId('context-panel')
    const recent = page.getByRole('region', { name: 'Recent chats' })
    await expect(panel.getByText(title)).toBeVisible()
    await expect(recent).toHaveCount(0)
    await page.keyboard.press('Control+Backslash')
    await expect(recent.getByText(title)).toBeVisible()
    await page.keyboard.press('Control+Backslash')
    await expect(recent).toHaveCount(0)
    await panel.getByRole('textbox', { name: 'Filter chats' }).fill(title)
    await panel.getByRole('link', { name: 'All chats' }).click()
    await expect(page.getByRole('heading', { name: 'All chats', exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBe(title)
  } finally {
    await page.request.delete(`/api/conversations/${chat.id}`)
  }
})

test('Code only asks for a selection when there are jobs to pick from', async ({ page }) => {
  await ignoreAppEvents(page)
  await page.route('**/api/code/jobs?*', route => route.fulfill({ json: { jobs: [], projects: [], has_more: false } }))
  await page.route('**/api/settings', async route => {
    const response = await route.fetch()
    const settings = await response.json()
    await route.fulfill({ response, json: { ...settings, code: { ...settings.code, engine: 'claude' } } })
  })
  await login(page)
  await page.goto('/code')
  await expect(page.getByText('No coding jobs yet')).toBeVisible()
  await expect(page.getByText('Pick a job')).toBeHidden()
  await page.getByRole('link', { name: 'Git', exact: true }).click()
  await expect(page.getByRole('tabpanel', { name: 'Git' })).toBeVisible()
  await page.goto('/code?state=running')
  await expect(page.getByRole('button', { name: 'Clear filters' })).toBeVisible()
  await expect(page.getByText('Pick a job')).toBeHidden()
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

test('the project chip leads the page chips, starts at All projects, and is one choice for every page', async ({ page }) => {
  await login(page)
  // The first of the page's filter chips, at the top of the page (spec 28 §1, A3).
  const header = page.getByRole('main').getByRole('group', { name: 'Filters' })
  await page.goto('/tasks')
  const chip = header.getByRole('button', { name: /^Showing / })
  await expect(chip).toHaveAccessibleName('Showing All projects')
  await chip.click()
  await page.getByRole('menuitemradio', { name: 'Uncategorized' }).click()
  await expect(chip).toHaveAccessibleName('Showing Uncategorized')
  // One choice for every page (spec 30): Documents and Code show it too.
  await rail(page).getByRole('link', { name: 'Docs', exact: true }).click()
  await expect(page).toHaveURL(/\/documents/)
  await expect(header.getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing Uncategorized')
  await rail(page).getByRole('link', { name: 'Code' }).click()
  await expect(header.getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing Uncategorized')
  // Changed there, it changes back here, and another tab of this browser follows.
  const other = await page.context().newPage()
  await other.goto('/tasks')
  await expect(other.getByRole('main').getByRole('group', { name: 'Filters' }).getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing Uncategorized')
  await header.getByRole('button', { name: /^Showing / }).click()
  await page.getByRole('menuitemradio', { name: 'All projects' }).click()
  await expect(other.getByRole('main').getByRole('group', { name: 'Filters' }).getByRole('button', { name: /^Showing / })).toHaveAccessibleName('Showing All projects')
  await other.close()
})

const mark = () => Math.random().toString(36).slice(2, 8)

test.describe('a tablet upright: list, then detail', () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true })

  test('Chats: the list fills the page; a chat opens alone and Back returns to the list', async ({ page }) => {
    await ignoreAppEvents(page)
    await login(page)
    const title = `E2E tablet list ${mark()}`
    const chat = (await (await page.request.post('/api/conversations', { data: { title } })).json()) as { id: string }
    try {
      await page.goto('/home')
      await rail(page).getByRole('link', { name: 'Chats' }).tap()
      await expect(page).toHaveURL(/\/chats$/)
      // The chat list itself (not All chats), with no panel beside it.
      await expect(page.getByRole('heading', { level: 1, name: 'Chats' })).toBeVisible()
      await expect(page.getByRole('textbox', { name: 'Filter chats' })).toBeVisible()
      await expect(page.getByTestId('context-panel')).toHaveCount(0)
      const row = page.getByRole('main').getByRole('region', { name: 'Today' }).getByRole('link', { name: new RegExp(title) })
      await row.tap()
      await expect(page).toHaveURL(new RegExp(`/c/${chat.id}$`))
      await expect(row).toHaveCount(0)
      await page.getByRole('link', { name: 'Back', exact: true }).tap()
      await expect(page).toHaveURL(/\/chats$/)
      await expect(row).toBeVisible()
      // Tapping Chats on the rail while there slides the panel over the page as a drawer.
      await rail(page).getByRole('link', { name: 'Chats' }).tap()
      await expect(page.getByTestId('context-panel')).toBeVisible()
    } finally {
      await page.request.delete(`/api/conversations/${chat.id}`)
    }
  })

  test('Documents: the list fills the page until a document is opened; back returns to it', async ({ page }) => {
    await ignoreAppEvents(page)
    await login(page)
    const title = `E2E tablet doc ${mark()}`
    const made = await page.request.post('/api/documents', { data: { title, folder: '' } })
    expect(made.ok()).toBe(true)
    const doc = (await made.json()) as { id: string }
    try {
      await page.goto('/documents')
      const find = page.getByRole('textbox', { name: 'Find by title' })
      await expect(find).toBeVisible()
      // No empty "Choose a document" pane beside the list.
      await expect(page.getByText('Choose a document')).toBeHidden()
      await find.fill(title)
      await page.getByRole('link', { name: title }).tap()
      await expect(page).toHaveURL(new RegExp(`/documents/${doc.id}`))
      // The document has the page: the list is put away.
      await expect(page.getByRole('heading', { name: title }).first()).toBeVisible()
      await expect(find).toBeHidden()
      await page.getByRole('link', { name: 'All documents' }).tap()
      await expect(page).toHaveURL(/\/documents$/)
      await expect(find).toHaveValue(title)
      await find.press('Enter')
      await expect(page).toHaveURL(new RegExp(`/documents/${doc.id}`))
    } finally {
      await page.request.delete(`/api/documents/${doc.id}`).catch(() => undefined)
    }
  })

  test('Code: the job list, a job alone with the way back, and the Git view', async ({ page, baseURL }) => {
    await ignoreAppEvents(page)
    await login(page)
    const s = mark()
    const project = `e2e-tablet-${s}`
    let computer: FakeComputer | undefined
    try {
      computer = await FakeComputer.connect(page.request, baseURL!, `E2E tablet PC ${s}`)
      const id = jobId()
      computer.job({
        id, device_job_dir: `C:\\anemo-bridge\\jobs\\${id}`, project, dir: `C:\\dev\\${project}`,
        started: new Date().toISOString(), prompt: `Tablet job ${s}`, resume_session: null, model: null, pid: 4242,
        state: 'running', ended: null, branch: null, stderr_tail: null,
      })
      expect(await computer.ackAtLeast(id, 0)).toBe(0)

      await page.goto('/code')
      const row = page.getByRole('region', { name: project, exact: true }).getByTestId('code-thread')
      await expect(row).toBeVisible()
      // No empty "Pick a job" pane beside the list.
      await expect(page.getByText('Pick a job')).toBeHidden()
      await row.tap()
      await expect(page).toHaveURL(/\/code\/[^/?]+/)
      await expect(row).toBeHidden()
      // The job's tabs: Git is one tap away.
      await expect(page.getByRole('tab', { name: 'Git' })).toBeVisible()
      await page.getByRole('link', { name: 'All jobs' }).first().tap()
      await expect(page).toHaveURL(/\/code$/)
      await expect(row).toBeVisible()
      // Git without a job: its own screen from the list.
      await page.getByRole('link', { name: 'Git', exact: true }).tap()
      await expect(page).toHaveURL(/\/code\/git$/)
    } finally {
      await computer?.remove()
    }
  })

  test('Settings: the list of sections, then a section with the way back', async ({ page }) => {
    await ignoreAppEvents(page)
    await login(page)
    await page.goto('/settings')
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page).toHaveURL(/\/settings$/)
    await page.getByRole('link', { name: 'Usage', exact: true }).tap()
    await expect(page).toHaveURL(/\/settings\/usage$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'General', exact: true })).toBeHidden()
    await page.getByRole('link', { name: 'Back to Settings' }).tap()
    await expect(page).toHaveURL(/\/settings$/)
  })
})

test.describe('a tablet on its side', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

  test('the overview uses the full page and the Chats drawer is available on demand', async ({ page }) => {
    await ignoreAppEvents(page)
    await login(page)
    await page.goto('/chats')
    const panel = page.getByTestId('context-panel')
    await expect(page.getByRole('heading', { level: 1, name: 'All chats' })).toBeVisible()
    await expect(panel).toHaveCount(0)
    await rail(page).getByRole('link', { name: 'Chats' }).tap()
    await expect(panel).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)

    await page.goto('/documents')
    const find = page.getByRole('textbox', { name: 'Find by title' })
    await expect(find).toBeVisible()
    await expect(page.getByText('Choose a document')).toHaveCount(0)
    await find.fill('release notes')
    await page.getByRole('button', { name: 'Table view' }).tap()
    await expect(page.getByRole('textbox', { name: 'Filter by title or property' })).toHaveValue('release notes')
    await page.getByRole('radio', { name: 'List' }).tap()
    await expect(find).toHaveValue('release notes')
    await find.press('Escape')
    await expect(find).toHaveValue('')
  })
})
