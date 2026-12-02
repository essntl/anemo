import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * Capture (spec 34): a shortcut, one line, Enter, and the task is there, with its day,
 * time and priority read from the line, without the model. On a phone the app icon's
 * Capture shortcut opens it; the tab bar's ＋ is a new chat (Artem, 2 Dec).
 */

signOutAfterEach()

test('desktop: N, a line, Enter: the task is saved in under 2 s, read as typed', async ({ page }) => {
  // Other workers' notifications would pop up and take the keyboard (shared user).
  await ignoreAppEvents(page)
  await login(page)
  await page.goto('/home')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  const title = `Capture ${Date.now()}`
  await page.keyboard.press('n')
  const box = page.getByTestId('capture-input')
  await expect(box).toBeFocused()
  await box.fill(`${title} tomorrow 14:00 !high #e2e`)
  await expect(page.getByTestId('capture-chips')).toContainText('14:00')
  const started = Date.now()
  await box.press('Enter')
  await expect(page.getByText('Task added.')).toBeVisible()
  expect(Date.now() - started, 'shortcut to saved task').toBeLessThan(2000)
  const tasks = (await (await page.request.get('/api/tasks', { params: { status: 'all' } })).json()) as { id: string; title: string; due_time: string | null; priority: number; tags: string[] }[]
  const saved = tasks.find((t) => t.title === title)
  expect(saved).toMatchObject({ due_time: '14:00:00', priority: 3, tags: ['e2e'] })
  await page.request.delete(`/api/tasks/${saved!.id}`)
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the ＋ starts a new chat; the icon’s Capture shortcut opens capture; a line goes onto today’s note', async ({ page }) => {
    await login(page)
    await page.goto('/home')
    const bar = page.getByRole('navigation', { name: 'Main' })
    await expect(bar.getByRole('button', { name: 'Capture' })).toHaveCount(0)
    await bar.getByRole('link', { name: 'New chat' }).tap()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // Where the app icon's "Capture" shortcut lands (manifest.webmanifest).
    await page.goto('/capture')
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('radio', { name: 'Daily note' }).tap()
    const line = `Noted on the go ${Date.now()}`
    await sheet.getByTestId('capture-input').fill(line)
    await sheet.getByRole('button', { name: 'Save' }).tap()
    await expect(page.getByText('Added to today’s note.')).toBeVisible()
    await expect.poll(async () => ((await (await page.request.get('/api/daily-notes/today')).json()) as { document: { content: string } | null }).document?.content ?? '').toContain(line)
  })
})
