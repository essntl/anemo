import { expect, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * Spec 35: Calendar > ⋯ > Calendars publishes your events at a private address that a
 * phone's calendar can subscribe to; a new address replaces the old one.
 */

signOutAfterEach()

test('publish the calendar: the private address serves your events as ICS', async ({ page, playwright }) => {
  await login(page)
  const title = `Feed check ${Date.now()}`
  const event = (await (await page.request.post('/api/calendar/events', {
    data: { title, start_at: '2026-12-09T10:00:00Z', end_at: '2026-12-09T11:00:00Z' },
  })).json()) as { id: string }
  try {
    await page.goto('/calendar')
    await page.getByRole('button', { name: 'Page actions' }).click()
    await page.getByRole('menuitem', { name: 'Calendars…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Calendars' })
    await dialog.getByRole('button', { name: /Publish my calendar|New address/ }).click()
    const url = await dialog.getByTestId('feed-url').inputValue()
    expect(url).toMatch(/\/api\/public\/calendar\/.+\.ics$/)
    // Without a login, as a phone's calendar fetches it.
    const anonymous = await playwright.request.newContext()
    const ics = await anonymous.get(url)
    expect(ics.status()).toBe(200)
    expect(await ics.text()).toContain(`SUMMARY:${title}`)
    await dialog.getByRole('button', { name: 'Stop publishing' }).click()
    await expect.poll(async () => (await anonymous.get(url)).status()).toBe(404)
    await anonymous.dispose()
  } finally {
    await page.request.delete(`/api/calendar/events/${event.id}`)
  }
})
