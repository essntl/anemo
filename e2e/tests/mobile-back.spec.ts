import { expect, type Page, test } from '@playwright/test'
import { fakeModels, login, signOutAfterEach } from './helpers'

/*
 * Back on a phone is up, not history (Artem, 30 Nov). A chat opened from anywhere (Home's
 * Continue, More's Recent, the Inbox, search, a link) goes back to the chat list, never to
 * where it was opened from: that sent him Home, and Chats from there reopened the same chat, in
 * a loop with no way to another chat until a reload. Each way in is checked: back lands on the
 * list, with the page moving back (a pop), and another chat opens from there. (Home's Running
 * lists Code jobs, not chats; a job's back already leads to the job list, codeTab.isJobList.)
 */

signOutAfterEach()
test.use({ viewport: { width: 390, height: 844 } })

type Chat = { id: string; title: string }

async function makeChats(page: Page): Promise<[Chat, Chat]> {
  const models = await fakeModels(page.request)
  const mark = Math.random().toString(36).slice(2, 7)
  const chats: Chat[] = []
  for (const name of ['Loop test one', 'Loop test two']) {
    const conv = (await (await page.request.post('/api/conversations', { data: { model_id: models.echo } })).json()) as { id: string }
    await page.request.post(`/api/conversations/${conv.id}/turns`, { data: { text: `hello ${name}`, model_id: models.echo, mode: 'chat' } })
    await expect.poll(async () => ((await (await page.request.get(`/api/conversations/${conv.id}`)).json()) as { active_run_id: string | null }).active_run_id).toBeNull()
    const title = `${name} ${mark}`
    await page.request.patch(`/api/conversations/${conv.id}`, { data: { title } })
    chats.push({ id: conv.id, title })
  }
  return chats as [Chat, Chat]
}

async function removeChats(page: Page, chats: Chat[]) {
  for (const c of chats) await page.request.delete(`/api/conversations/${c.id}`).catch(() => undefined)
}

/** In the chat: back lands on the chat list, moving back, and the other chat opens from it. */
async function backToListAndOn(page: Page, chat: Chat, other: Chat) {
  await expect(page).toHaveURL(new RegExp(`/c/${chat.id}`))
  await page.getByRole('main').getByRole('link', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(/\/chats(\?|$)/)
  expect(await page.evaluate(() => document.documentElement.dataset.nav)).toBe('pop')
  const otherRow = page.getByRole('main').locator(`a[href="/c/${other.id}"]`).first()
  await expect(otherRow).toBeVisible()
  await otherRow.click()
  await expect(page).toHaveURL(new RegExp(`/c/${other.id}`))
  // And from that one too, back is the list.
  await page.getByRole('main').getByRole('link', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(/\/chats(\?|$)/)
}

test('back from a chat opened from Home’s Continue goes to the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  try {
    await page.goto('/home')
    await page.getByRole('main').locator(`a[href="/c/${chat.id}"]`).first().click()
    await backToListAndOn(page, chat, other)
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('back from a chat opened from More’s Recent goes to the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  try {
    // Opened once on this device, so it is under Recent.
    await page.goto(`/c/${chat.id}`)
    await expect(page.getByRole('main').getByText(`hello ${chat.title.split(' ').slice(0, 2).join(' ')}`).first()).toBeVisible()
    await page.goto('/home')
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).tap()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await sheet.getByRole('region', { name: 'Recent' }).locator(`a[href="/c/${chat.id}"]`).click()
    await backToListAndOn(page, chat, other)
    // System back after it never leads back into a loop: the chat list or the chat, then on.
    await page.goBack()
    await expect(page).not.toHaveURL(/\/home$/)
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('back from a chat opened from an Inbox notification goes to the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  const note = {
    id: '0190cccc-0000-7000-8000-000000000001', title: `Finished: ${chat.title}`, body: 'The agent is done.',
    level: 'info', kind: 'agent', link: `/c/${chat.id}`, read_at: null, created_at: new Date().toISOString(),
  }
  await page.route(/\/api\/notifications\?/, (route) => route.fulfill({ json: [note] }))
  await page.route('**/api/notifications/summary', (route) => route.fulfill({ json: { unread: 1 } }))
  await page.route(/\/api\/notifications\/[^/?]+\/read|\/api\/notifications\/read/, (route) => route.fulfill({ status: 204 }))
  try {
    await page.goto('/notifications')
    const row = page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: note.title })
    await row.getByRole('button', { name: 'Open' }).click()
    await backToListAndOn(page, chat, other)
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('back from a chat opened from search goes to the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  try {
    // A phone's way to search: More's field, which hands the text to the search (a touch
    // screen has no Ctrl+K).
    await page.goto('/home')
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'More' }).tap()
    await page.getByRole('dialog', { name: 'More' }).getByRole('textbox', { name: 'Search' }).fill(chat.title)
    // The search palette, or the Search page: the chat's result there (not a link to it that
    // Home has under them).
    // The chat's own result (named after it), else "search for …", which opens the Search page.
    const chatResult = page.getByRole('option', { name: new RegExp(`^${chat.title}`) })
    const anyResult = page.getByRole('option').filter({ hasText: chat.title })
    await expect.poll(async () => (await anyResult.count()) > 0 || new URL(page.url()).pathname === '/search').toBe(true)
    // The chat's own result comes with the search's answer (after its 200 ms debounce), which can
    // be after an option naming the text is there: deciding at once took the other way, then
    // clicked the chat's result, which had arrived meanwhile, and waited for /search in vain.
    await chatResult.first().waitFor({ timeout: 5_000 }).catch(() => undefined)
    if (await chatResult.count()) await chatResult.first().click()
    else {
      if (await anyResult.count()) await anyResult.first().click()
      await expect(page).toHaveURL(/\/search/)
      await page.getByRole('main').getByRole('link', { name: new RegExp(chat.title) }).first().click()
    }
    await backToListAndOn(page, chat, other)
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('back from a chat reached by a link or a reload goes to the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  try {
    await page.goto(`/c/${chat.id}`)
    await page.reload()
    await backToListAndOn(page, chat, other)
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('from inside a chat, Chats on the rail (a tablet) shows the chat list', async ({ page }) => {
  await login(page)
  const [chat, other] = await makeChats(page)
  try {
    await page.setViewportSize({ width: 820, height: 1180 })
    await page.goto(`/c/${chat.id}`)
    await page.getByRole('navigation', { name: 'Places' }).getByRole('link', { name: /^Chats/ }).click()
    // An upright tablet shows the list as the Chats panel, sliding in over the chat (spec 30);
    // a wider screen as the list page. Either way, another chat opens from it.
    const list = page.getByTestId('context-panel').or(page.getByRole('main'))
    await list.locator(`a[href="/c/${other.id}"]`).first().click()
    await expect(page).toHaveURL(new RegExp(`/c/${other.id}`))
  } finally {
    await removeChats(page, [chat, other])
  }
})

test('back to a filtered chat list restores the search without stealing focus', async ({ page }) => {
  await login(page)
  const title = `Research ${Math.random().toString(36).slice(2, 9)}`
  const result = await page.request.post('/api/conversations', { data: { title } })
  expect(result.ok()).toBe(true)
  const chat = await result.json() as Chat
  try {
    await page.goto('/chats')
    await page.getByRole('button', { name: 'Search chats' }).tap()
    const filter = page.getByRole('textbox', { name: 'Filter chats' })
    await filter.fill(title)
    await page.getByRole('link', { name: new RegExp(title) }).tap()
    await page.getByRole('link', { name: 'Back', exact: true }).tap()
    await expect(filter).toHaveValue(title)
    await expect(filter).not.toBeFocused()
    await page.getByRole('button', { name: 'Select and manage chats' }).tap()
    await expect(page.getByRole('textbox', { name: 'Search chats' })).toHaveValue(title)
    await page.getByRole('link', { name: 'Back', exact: true }).tap()
    await expect(filter).toHaveValue(title)
    await page.getByRole('button', { name: 'Clear the search' }).tap()
    await expect(filter).toHaveValue('')
  } finally {
    await removeChats(page, [chat])
  }
})
