import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach, useNavigationLock } from './helpers'

/*
 * Profile (spec 33 §5.3b): Stats and Settings → Profile on one page, opened from the avatar.
 * The name is changed where it is (it is the page's heading); the old addresses land here.
 * With Focus switched off, every focus part is gone and nothing scrolls sideways.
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
    // The name is the heading; "Profile" is the tab's title, not a heading on the page.
    await expect(page.getByRole('heading', { level: 1, name: before.display_name || /\S/ })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toHaveCount(0)
    await expect(page).toHaveTitle(/^Profile/)

    const name = `E2E ${Date.now()}`
    await page.getByRole('button', { name: /^Change your name/ }).click()
    const field = page.getByRole('textbox', { name: 'Your name' })
    await field.fill(name)
    await field.press('Enter')
    await expect(page.getByRole('button', { name: `Change your name (${name})` })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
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

test('Focus switched off: the page stays, every focus part is gone, and it fits phone to 1440p', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await useNavigationLock()
  const before = ((await (await page.request.get('/api/settings')).json()) as { navigation: { pinned: string[]; more: string[]; off: string[] } }).navigation
  // Something to count, so the tiles and sections show (not the empty card).
  const task = (await (await page.request.post('/api/tasks', { data: { title: `Profile e2e ${Date.now()}` } })).json()) as { id: string }
  await page.request.patch(`/api/tasks/${task.id}`, { data: { status: 'done' } })
  try {
    // A page is in one place only: out of the rail and More, into Off.
    const without = (pages: string[]) => pages.filter((p) => p !== 'focus')
    const put = await page.request.put('/api/settings/navigation', { data: { ...before, pinned: without(before.pinned), more: without(before.more), off: [...without(before.off), 'focus'] } })
    expect(put.ok(), await put.text()).toBe(true)
    for (const size of [{ width: 360, height: 780 }, { width: 820, height: 1180 }, { width: 2560, height: 1440 }]) {
      await page.setViewportSize(size)
      await page.goto('/profile?range=month')
      const tiles = page.locator('[data-profile-tiles] > *')
      await expect(tiles).toHaveCount(4)
      await expect(page.getByText('Plan done', { exact: true })).toBeVisible()
      for (const gone of ['Focused', 'Daily average']) await expect(page.getByText(gone, { exact: true })).toHaveCount(0)
      for (const gone of ['Focus per day', 'Focus per week', 'Top tasks by focus', 'When you focus', 'Sessions', 'Last 6 months']) {
        await expect(page.getByRole('heading', { name: gone, exact: true })).toHaveCount(0)
      }
      await expect(page.getByRole('heading', { name: 'Weeks' })).toBeVisible()
      await expect(page.getByRole('columnheader', { name: 'Focused' })).toHaveCount(0)
      await expect(page.getByRole('link', { name: 'Start focusing' })).toHaveCount(0)
      // Two columns of tiles, no hole: the four tiles fill two rows.
      const boxes = await tiles.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), y: Math.round(r.y) })))
      expect(new Set(boxes.map((b) => b.x)).size, `columns at ${size.width}px`).toBe(2)
      expect(new Set(boxes.map((b) => b.y)).size, `rows at ${size.width}px`).toBe(2)
      // Nothing ends right of the window (what a box clips or scrolls inside it is its business).
      const outside = await page.evaluate(() => [...document.querySelectorAll('[data-page-body] *')].filter((el) => {
        const box = el.getBoundingClientRect()
        if (!box.width || box.right <= window.innerWidth + 0.5) return false
        for (let up = el.parentElement; up && !up.matches('[data-page-body]'); up = up.parentElement) {
          if (getComputedStyle(up).overflowX !== 'visible') return false
        }
        return true
      }).map((el) => el.outerHTML.slice(0, 80)))
      expect(outside, `wider than the window at ${size.width}px`).toEqual([])
    }
  } finally {
    await page.request.put('/api/settings/navigation', { data: before })
    await page.request.delete(`/api/tasks/${task.id}`)
  }
})
