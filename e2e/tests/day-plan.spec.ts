import { expect, test } from '@playwright/test'
import { fakeModels, ignoreAppEvents, login, signOutAfterEach, useHomeLayout } from './helpers'

/*
 * Day plan (docs/specs/31-day-plan.md): the morning notification's link opens the "Plan
 * your day" sheet on Home; sending it starts a planning run (the fake `agent` model plans
 * the picked tasks an hour each from 09:00, backend/app/providers/adapters/fake.py); the
 * widget shows "Planning…" and then the timeline, where a task is ticked off.
 *
 * Today has one plan for the whole stack, so the test only plans when today isn't planned
 * yet. The user's Day plan settings and Home layout are put back afterwards.
 */

signOutAfterEach()

test('plan the day from the sheet, see the timeline, tick a task off', async ({ page }) => {
  // Other workers' notifications would pop up over the sheet; the widget polls while the
  // run works, so the event stream isn't needed.
  await ignoreAppEvents(page)
  await login(page)
  await useHomeLayout()
  const models = await fakeModels(page.request)
  const before = (await (await page.request.get('/api/settings')).json()) as Record<string, unknown>
  const stamp = Date.now().toString(36)
  const titles = [`Write the report ${stamp}`, `Call the bank ${stamp}`]
  const ids: string[] = []
  try {
    for (const title of titles) {
      const r = await page.request.post('/api/tasks', { data: { title } })
      expect(r.ok()).toBeTruthy()
      ids.push((await r.json()).id)
    }
    const set = await page.request.put('/api/settings/day_plan', { data: { enabled: true, model_id: models.agent } })
    expect(set.ok()).toBeTruthy()
    // The widget on Home, first.
    await page.request.put('/api/settings/home', {
      data: { layout: [{ id: 'plan', w: 1, h: 3, hidden: false }], mobile_layout: [{ id: 'plan', w: 1, h: 3, hidden: false }] },
    })
    const today = await (await page.request.get('/api/day-plan/today')).json()

    // The notification's link: Home with the sheet open.
    await page.goto('/home?plan=form')
    const widget = page.locator('[data-widget="plan"]')
    if (today.state === 'none') {
      const sheet = page.getByRole('dialog', { name: 'Plan your day' })
      await expect(sheet).toBeVisible()
      await sheet.getByRole('textbox', { name: 'What’s on today?' }).fill('A quiet day, the report first.')
      await sheet.getByRole('textbox', { name: 'Priority 1' }).fill('The report')
      for (const title of titles) await sheet.getByRole('checkbox', { name: title }).check()
      await sheet.getByRole('button', { name: 'Plan my day' }).click()
      await expect(sheet).toBeHidden()
    } else {
      await page.keyboard.press('Escape')
    }

    // The timeline, once the run is done.
    const timeline = widget.getByRole('list', { name: 'Timeline' })
    await expect(timeline).toBeVisible({ timeout: 30_000 })
    if (today.state === 'none') {
      await expect(timeline.getByRole('link', { name: titles[0] })).toBeVisible()
      await expect(timeline).toContainText('09:00')
      await expect(timeline.getByRole('link', { name: titles[1] })).toBeVisible()
    }

    // When the next "Plan your day" comes, with Change for a one-off different time.
    await expect(widget.getByText(/^(Next prompt: |No prompt coming up)/)).toBeVisible()
    await expect(widget.getByRole('button', { name: 'Change' })).toBeVisible()

    // Tick the first one off: it is done in Tasks too.
    const first = timeline.getByRole('checkbox').first()
    await first.click()
    await expect(first).toHaveAttribute('aria-checked', 'true')
    if (today.state === 'none') {
      const task = (await (await page.request.get('/api/tasks', { params: { status: 'all' } })).json()).find((t: { id: string }) => t.id === ids[0])
      expect(task.status).toBe('done')
      expect(task.due_time).toBe('09:00:00')
      expect(task.remind_minutes).toBe(5)
    }
  } finally {
    await page.request.put('/api/settings/day_plan', { data: before.day_plan })
    await page.request.put('/api/settings/home', { data: before.home })
    for (const id of ids) await page.request.delete(`/api/tasks/${id}`)
  }
})
