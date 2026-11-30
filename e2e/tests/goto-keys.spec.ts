import { expect, test } from '@playwright/test'
import { fakeModels, login, signOutAfterEach } from './helpers'

/*
 * G then a letter opens a section where you were, as the rail does (Artem, 30 Nov): G M after G D
 * goes back to the chat you had open, with its unsent text and its scroll, not to the list.
 */

signOutAfterEach()

test('G D then G M: back in the same chat, its draft and scroll kept', async ({ page }) => {
  await login(page)
  const models = await fakeModels(page.request)
  const chat = (await (await page.request.post('/api/conversations', { data: { model_id: models.echo } })).json()) as { id: string }
  try {
    // A chat long enough to scroll.
    for (let n = 1; n <= 6; n++) {
      const text = `Line ${n}\n\n${Array.from({ length: 12 }, (_, i) => `- point ${n}.${i} of a long enough message`).join('\n')}`
      await page.request.post(`/api/conversations/${chat.id}/turns`, { data: { text, model_id: models.echo, mode: 'chat' } })
      await expect.poll(async () => ((await (await page.request.get(`/api/conversations/${chat.id}`)).json()) as { active_run_id: string | null }).active_run_id, { timeout: 30_000 }).toBeNull()
    }
    await page.goto(`/c/${chat.id}`)
    await expect(page.getByText('point 6.11 of a long enough message').first()).toBeVisible()
    const box = page.getByRole('textbox', { name: /Message/ }).first()
    await box.fill('an unsent thought')
    // Scrolled up, away from the end.
    const scroller = page.locator('main .overflow-y-auto').filter({ has: page.getByText('Line 1').first() }).first()
    await scroller.evaluate((el) => {
      el.scrollTop = 200
      el.dispatchEvent(new Event('scroll'))
    })
    await page.waitForTimeout(300)
    const top = await scroller.evaluate((el) => el.scrollTop)

    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('g')
    await page.keyboard.press('d')
    await expect(page).toHaveURL(/\/documents/)
    await page.keyboard.press('g')
    await page.keyboard.press('m')
    await expect(page).toHaveURL(new RegExp(`/c/${chat.id}`))
    await expect(page.getByRole('textbox', { name: /Message/ }).first()).toHaveValue('an unsent thought')
    await expect.poll(() => page.locator('main .overflow-y-auto').filter({ has: page.getByText('Line 1').first() }).first().evaluate((el) => el.scrollTop)).toBeGreaterThan(top - 20)
    expect(await page.locator('main .overflow-y-auto').filter({ has: page.getByText('Line 1').first() }).first().evaluate((el) => el.scrollTop)).toBeLessThan(top + 20)

    // In the chat, G M again: the chat list.
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('g')
    await page.keyboard.press('m')
    await expect(page).toHaveURL(/\/chats(\?|$)/)
  } finally {
    await page.request.delete(`/api/conversations/${chat.id}`)
  }
})
