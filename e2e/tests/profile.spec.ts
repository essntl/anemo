import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * Profile (spec 33 §5.3b): Stats and Settings → Profile on one page, opened from the avatar.
 * The name is changed where it is; the old addresses land here.
 */

signOutAfterEach()

test('the avatar opens Profile; the name is changed in place; the range stays in the address', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  const before = ((await (await page.request.get('/api/settings')).json()) as { profile: { display_name: string; avatar_id: string | null } }).profile
  try {
    await page.goto('/home')
    await page.getByRole('navigation', { name: 'Places' }).getByRole('button', { name: 'Account' }).click()
    await page.getByRole('menuitem', { name: 'Profile' }).click()
    await expect(page).toHaveURL(/\/profile$/)
    await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible()

    const name = `E2E ${Date.now()}`
    await page.getByRole('button', { name: /^Change your name/ }).click()
    const field = page.getByRole('textbox', { name: 'Your name' })
    await field.fill(name)
    await field.press('Enter')
    await expect(page.getByRole('button', { name: `Change your name (${name})` })).toBeVisible()
    await expect.poll(async () => ((await (await page.request.get('/api/settings')).json()) as { profile: { display_name: string } }).profile.display_name).toBe(name)

    await page.getByRole('radio', { name: 'Month', exact: true }).click()
    await expect(page).toHaveURL(/range=month/)
    await expect(page.getByText('Day plans', { exact: true }).or(page.getByText('Nothing to count yet'))).toBeVisible()
  } finally {
    await page.request.put('/api/settings/profile', { data: before })
  }
})

test('/stats and Settings → Profile land on Profile; the Days view at its day plans', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await page.goto('/stats')
  await expect(page).toHaveURL(/\/profile$/)
  await page.goto('/stats?view=days')
  await expect(page).toHaveURL(/\/profile#day-plans$/)
  await page.goto('/settings/profile')
  await expect(page).toHaveURL(/\/profile$/)
  // Settings has no Profile section any more.
  await page.goto('/settings')
  await expect(page.getByRole('link', { name: 'Profile', exact: true })).toHaveCount(0)
})
