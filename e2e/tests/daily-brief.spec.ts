import { expect, test } from '@playwright/test'
import { fakeModels, ignoreAppEvents, login, signOutAfterEach, useHomeLayout } from './helpers'

/*
 * Daily Brief (replaces retired Day Plan):
 * - Configurable schedule, extra checks, and read-only MCP allowlist in Settings → Daily Brief.
 * - On-demand Refresh now on Home produces a concise brief without creating tasks or documents.
 * - Rolling history is stored and inspectable.
 */

signOutAfterEach()

test('configure Daily Brief, refresh on Home, and verify zero tasks or documents are created', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  await useHomeLayout()
  const models = await fakeModels(page.request)
  const before = (await (await page.request.get('/api/settings')).json()) as Record<string, unknown>
  const stamp = Date.now().toString(36)
  const taskTitle = `Daily brief focus task ${stamp}`
  const createdTask = (await (await page.request.post('/api/tasks', { data: { title: taskTitle } })).json()) as { id: string }

  try {
    await page.request.put('/api/settings/daily_brief', {
      data: {
        enabled: true,
        schedule: 'weekdays',
        time: '08:00',
        model_id: models.agent,
        extra_checks: 'Check open client items',
        mcp_tools: [],
        notify: true,
        skip_notify_if_quiet: true,
      },
    })
    await page.request.put('/api/settings/home', {
      data: {
        layout: [{ id: 'daily_brief', w: 1, h: 2, hidden: false }],
        mobile_layout: [{ id: 'daily_brief', w: 1, h: 2, hidden: false }],
      },
    })

    // Settings → Daily Brief shows schedule, extra checks, and read-only MCP guard.
    await page.goto('/settings/daily-brief')
    await expect(page.getByRole('heading', { name: 'Daily Brief' }).first()).toBeVisible()
    await expect(page.getByText('Read-only MCP tools')).toBeVisible()

    // Home shows Daily Brief widget and Refresh now generates a concise brief.
    await page.goto('/home')
    const widget = page.locator('[data-widget="daily_brief"]')
    await expect(widget).toBeVisible()
    await widget.getByRole('button', { name: 'Refresh now' }).click()
    await expect(widget).toContainText(taskTitle, { timeout: 30_000 })

    // Daily Brief never creates Day Plan Markdown documents or day-plan tasks.
    const docsAfter = ((await (await page.request.get('/api/documents')).json()) as { documents: { path: string }[] }).documents
    const tasksAfter = ((await (await page.request.get('/api/tasks?status=all&include_archived=true')).json()) as { tags: string[]; created_by: string }[])
    expect(docsAfter.filter((d) => d.path.startsWith('documents/plans/'))).toEqual([])
    expect(tasksAfter.filter((t) => t.created_by === 'daily_brief' || t.tags.includes('day-plan'))).toEqual([])
  } finally {
    await page.request.put('/api/settings/daily_brief', { data: before.daily_brief })
    await page.request.put('/api/settings/home', { data: before.home })
    await page.request.delete(`/api/tasks/${createdTask.id}`).catch(() => undefined)
  }
})
