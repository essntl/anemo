import { expect, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * Files and the shared project chip (spec 30 §1): picking a project opens its folder, the one
 * already chosen too; browsed out of it, the chip is dimmed and a tap comes back; browsing by
 * hand never changes the project the other pages show.
 */

signOutAfterEach()

test('Files: the project chip takes you to the project folder, and back to it', async ({ page }) => {
  await login(page)
  const name = `Files chip ${Math.random().toString(36).slice(2, 8)}`
  const project = (await (await page.request.post('/api/projects', { data: { name } })).json()) as { id: string; files_path: string }
  // A folder inside the project's folder, to wander into.
  await page.request.post('/api/files/folder', { data: { path: `${project.files_path}/notes` } })
  const chips = page.getByRole('main').getByRole('group', { name: 'Filters' })
  try {
    await page.goto('/files')
    const chip = chips.getByRole('button', { name: /^Showing / })
    await chip.click()
    await page.getByRole('menuitemradio', { name }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('path')).toBe(project.files_path)

    // Inside the project (a subfolder): still the project's, not dimmed. Picking the same
    // project again brings you to its folder.
    await page.goto(`/files?path=${encodeURIComponent(`${project.files_path}/notes`)}`)
    await expect(chips.getByRole('button', { name: `Showing ${name}` })).not.toHaveAttribute('data-away')
    await chips.getByRole('button', { name: `Showing ${name}` }).click()
    await page.getByRole('menuitemradio', { name }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('path')).toBe(project.files_path)

    // Browsed out of it by hand (the workspace): dimmed, and one tap comes back.
    await page.goto('/files?path=.')
    const back = chips.getByRole('button', { name: `Back to ${name}` })
    await expect(back).toHaveAttribute('data-away', 'true')
    // The other pages still show the project.
    await page.goto('/tasks')
    await expect(chips.getByRole('button', { name: `Showing ${name}` })).toBeVisible()
    await page.goto('/files?path=.')
    await back.click()
    await expect.poll(() => new URL(page.url()).searchParams.get('path')).toBe(project.files_path)
    await expect(chips.getByRole('button', { name: `Showing ${name}` })).not.toHaveAttribute('data-away')
  } finally {
    await page.evaluate(() => localStorage.removeItem('anemo-project'))
    await page.request.delete(`/api/projects/${project.id}`)
  }
})
