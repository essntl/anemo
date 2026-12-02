import { expect, test } from '@playwright/test'
import { ignoreAppEvents, login, signOutAfterEach } from './helpers'

/*
 * Needs you, worked out by rules (spec 38): a waiting-for task whose follow-up day has come
 * shows at the top of the Inbox with its reason; Later puts it off until tomorrow, Done
 * finishes the task.
 */

signOutAfterEach()

test('a follow-up shows in the Inbox; Later hides it, Done finishes the task', async ({ page }) => {
  await ignoreAppEvents(page)
  await login(page)
  // Two days back: due in any time zone the shared user may have (another test can set one).
  const due = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10)
  const make = async (title: string) =>
    ((await (await page.request.post('/api/tasks', { data: { title, status: 'waiting', do_date: due } })).json()) as { id: string })
  const stamp = Date.now()
  const later = await make(`Hear back from the bank ${stamp}`)
  const finish = await make(`Chase the invoice ${stamp}`)
  try {
    // The feed has it (so a failure below is the page's, not the rules').
    await expect.poll(async () => ((await (await page.request.get('/api/attention')).json()) as { title: string }[])
      .some((s) => s.title === `Hear back from the bank ${stamp}`)).toBe(true)
    await page.goto('/notifications')
    const section = page.getByRole('region', { name: /^Needs you/ })
    const row = (title: string) => section.getByRole('listitem').filter({ hasText: title })
    await expect(row(`Hear back from the bank ${stamp}`)).toContainText('Waiting for someone: time to follow up')

    await row(`Hear back from the bank ${stamp}`).getByRole('button', { name: 'Later' }).click()
    await expect(row(`Hear back from the bank ${stamp}`)).toHaveCount(0)

    await row(`Chase the invoice ${stamp}`).getByRole('button', { name: 'Done' }).click()
    await expect(row(`Chase the invoice ${stamp}`)).toHaveCount(0)
    const task = (await (await page.request.get('/api/tasks', { params: { status: 'all' } })).json()) as { id: string; status: string }[]
    expect(task.find((t) => t.id === finish.id)?.status).toBe('done')
  } finally {
    for (const t of [later, finish]) await page.request.delete(`/api/tasks/${t.id}`)
  }
})
