import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * "Keep a copy on this device" (spec 43): off by default; switched on, a capture made offline
 * waits on the device and is sent when the connection is back.
 */

signOutAfterEach()

test('a capture made offline is kept on the device and sent when back online', async ({ page, context }) => {
  await ignoreAppEvents(page)
  await login(page)
  await page.goto('/settings/general')
  const keep = page.getByRole('switch', { name: 'Keep a copy on this device' })
  await expect(keep).not.toBeChecked() // off by default
  await keep.click()
  await expect(keep).toBeChecked()

  await page.goto('/home')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await context.setOffline(true)
  await expect(page.getByRole('status').filter({ hasText: 'Offline' })).toBeVisible()
  const title = `Offline thought ${Date.now()}`
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('n')
  await page.getByTestId('capture-input').fill(title)
  await page.getByTestId('capture-input').press('Enter')
  await expect(page.getByText('Saved on this device: it is sent when you are back online.')).toBeVisible()

  await context.setOffline(false)
  await expect(page.getByText('Sent 1 capture made offline.')).toBeVisible()
  const tasks = (await (await page.request.get('/api/tasks', { params: { status: 'all' } })).json()) as { id: string; title: string }[]
  const made = tasks.find((t) => t.title === title)
  expect(made).toBeTruthy()
  await page.request.delete(`/api/tasks/${made!.id}`)
  // Switched off again: the copy and the queue are gone.
  await page.goto('/settings/general')
  await page.getByRole('switch', { name: 'Keep a copy on this device' }).click()
})
