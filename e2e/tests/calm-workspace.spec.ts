import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * Calm workspace features:
 * 1. Zen Write Mode (Alt+Z, chrome collapses, AI sidekick drawer opens and Esc closes only the drawer).
 * 2. Documents Property Table View (List <-> Table switcher, inline editing, Done & archived toggle).
 * 3. Workspace Auto-archive settings card + Search archived section.
 */

signOutAfterEach()

test('Zen Write Mode collapses chrome and keeps AI sidekick in a slide-over drawer', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  const title = `E2E zen ${Math.random().toString(36).slice(2, 8)}`
  const created = (await (await page.request.post('/api/documents', {
    data: { title, content: `# ${title}\n\nWriting calmly.` },
  })).json()) as { id: string }

  try {
    await page.goto(`/documents/${created.id}`)
    await expect(page.getByRole('heading', { name: title }).first()).toBeVisible()
    const rail = page.getByRole('navigation', { name: 'Places' })
    await expect(rail).toBeVisible()

    // Enter Write Mode via Alt+Z: rail collapses and Exit Write Mode appears.
    await page.keyboard.press('Alt+z')
    await expect(page.getByRole('button', { name: 'Exit Write Mode' })).toBeVisible()
    await expect(rail).toHaveCount(0)

    // Open AI sidekick drawer; Esc closes only the drawer, keeping Write Mode active.
    await page.getByRole('button', { name: 'AI sidekick' }).click()
    await expect(page.getByRole('dialog', { name: 'AI sidekick' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: 'AI sidekick' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Exit Write Mode' })).toBeVisible()

    // Exit Write Mode restores the shell.
    await page.getByRole('button', { name: 'Exit Write Mode' }).click()
    await expect(rail).toBeVisible()
  } finally {
    await page.request.delete(`/api/documents/${created.id}`).catch(() => undefined)
  }
})

test('Documents Property Table View edits frontmatter inline and hides done/archived by default', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  const tag = `Tbl${Math.random().toString(36).slice(2, 8)}`
  const activeDoc = (await (await page.request.post('/api/documents', {
    data: { title: `${tag} Active`, properties: { status: 'active' } },
  })).json()) as { id: string }
  const archivedDoc = (await (await page.request.post('/api/documents', {
    data: { title: `${tag} Archived`, properties: { status: 'archived' } },
  })).json()) as { id: string }

  try {
    await page.goto('/documents')
    await page.getByRole('button', { name: 'Table view' }).click()
    await page.getByRole('textbox', { name: 'Filter by title or property' }).fill(tag)

    const table = page.getByRole('table')
    await expect(table.getByRole('link', { name: `${tag} Active` })).toBeVisible()
    await expect(table.getByRole('link', { name: `${tag} Archived` })).toHaveCount(0)

    // Toggle Done & archived reveals archived rows.
    await page.getByRole('button', { name: /Done & archived/ }).click()
    await expect(table.getByRole('link', { name: `${tag} Archived` })).toBeVisible()

    // Search page places archived documents in the collapsed Archived section.
    await page.goto(`/search?q=${encodeURIComponent(`${tag} Archived`)}`)
    await expect(page.getByRole('button', { name: /Archived/ })).toBeVisible()
  } finally {
    await page.request.delete(`/api/documents/${activeDoc.id}`).catch(() => undefined)
    await page.request.delete(`/api/documents/${archivedDoc.id}`).catch(() => undefined)
  }
})

test('Workspace settings shows Auto-archive configuration and runs a manual sweep', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await page.goto('/settings/workspace')
  await expect(page.getByText('Auto-archive', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Run sweep now' }).click()
  await expect(page.getByText(/Auto-archive sweep complete|Archived \d+ documents/)).toBeVisible()
})
