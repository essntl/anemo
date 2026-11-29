import { expect, type Page, test } from '@playwright/test'
import { login, signOutAfterEach, useNavigationLock } from './helpers'

/*
 * Settings > Pages (where each page goes, and turning one off) and the app's language
 * (Settings > General). Both are saved on the server; the user's own choices are put
 * back afterwards.
 */

signOutAfterEach()
// The rail (not the phone's tab bar) is what these look at.
test.use({ viewport: { width: 1280, height: 800 } })

async function settings(page: Page) {
  return (await (await page.request.get('/api/settings')).json()) as { navigation: unknown; general: Record<string, unknown> }
}

test('move a page onto the rail and turn another off', async ({ page }) => {
  await login(page)
  await useNavigationLock()
  const before = (await settings(page)).navigation
  try {
    await page.request.put('/api/settings/navigation', {
      data: {
        pinned: ['home', 'notifications', 'tasks', 'calendar', 'documents', 'files'],
        more: ['projects', 'focus', 'music', 'runs', 'automations', 'agents', 'memory'],
        off: [],
      },
    })
    await page.goto('/settings/pages')
    const rail = page.getByRole('navigation', { name: 'Places' })
    await expect(rail.getByRole('link', { name: 'Tasks' })).toBeVisible()
    await expect(rail.getByRole('link', { name: 'Focus' })).toHaveCount(0)

    // Focus: from "More" (the launcher) onto the rail.
    await page.getByRole('combobox', { name: 'Where Focus goes' }).click()
    await page.getByRole('option', { name: 'Rail' }).click()
    await expect(rail.getByRole('link', { name: 'Focus' })).toBeVisible()

    // Music: off. It leaves the menus, Home and the search box, and its address leads Home.
    await page.getByRole('combobox', { name: 'Where Music goes' }).click()
    await page.getByRole('option', { name: 'Off' }).click()
    await expect(page.getByRole('region', { name: 'Off' }).getByText('Music')).toBeVisible()
    await expect.poll(async () => (await settings(page)).navigation).toMatchObject({ off: ['music'] })
    await rail.getByRole('button', { name: 'All pages' }).click()
    const more = page.getByTestId('launcher')
    await expect(more.getByRole('link', { name: 'Runs' })).toBeVisible()
    await expect(more.getByRole('link', { name: 'Music' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await page.goto('/music')
    await expect(page).toHaveURL(/\/home$/)
    await expect(page.locator('[data-widget="focus"]')).toBeVisible()
    await expect(page.locator('[data-widget="music"]')).toHaveCount(0)

    // The agents no longer have the music tools.
    const tools = (await (await page.request.get('/api/tools')).json()) as { name: string }[]
    expect(tools.map((t) => t.name)).not.toContain('queue_music')
    expect(tools.map((t) => t.name)).toContain('start_focus')

    // And back on.
    await page.goto('/settings/pages')
    await page.getByRole('button', { name: 'Reset' }).click()
    await expect(page.getByText('Every page is on.')).toBeVisible()
    await page.goto('/music')
    await expect(page).toHaveURL(/\/music$/)
  } finally {
    await page.request.put('/api/settings/navigation', { data: before })
  }
})

test('the app in Ukrainian and Russian', async ({ page }) => {
  await login(page)
  const before = (await settings(page)).general
  try {
    await page.request.put('/api/settings/general', { data: { ...before, language: 'en' } })
    await page.goto('/settings/general')
    await page.getByRole('combobox', { name: 'Language' }).click()
    await page.getByRole('option', { name: 'Українська' }).click()
    // The General card's Save (Long chats below has its own).
    await page.getByRole('button', { name: 'Save' }).first().click()
    // The whole app is drawn again in the new language, without a reload.
    await expect(page.getByRole('navigation', { name: 'Розділи' }).getByRole('button', { name: 'Пошук' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Розділи' }).getByRole('link', { name: 'Завдання' })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('lang', 'uk')

    // Skills are called in the language too: "/план " picks the Plan skill, as "/plan " does.
    await page.goto('/')
    const box = page.locator('main textarea').first() // the message box (a combobox while its menu is open)
    await box.fill('/пл')
    await expect(page.getByRole('option', { name: /План.*\/план/ })).toBeVisible()
    await box.pressSequentially('ан ')
    await expect(page.getByRole('button', { name: /^Навичка: План/ })).toBeVisible()
    await expect(box).toHaveValue('')
    await page.goto('/settings/general')

    // It is remembered: a reload shows it at once.
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Розділи' }).getByRole('button', { name: 'Пошук' })).toBeVisible()

    await page.getByRole('combobox', { name: 'Мова' }).click()
    await page.getByRole('option', { name: 'Русский' }).click()
    await page.getByRole('button', { name: 'Зберегти' }).first().click()
    await expect(page.getByRole('navigation', { name: 'Разделы' }).getByRole('button', { name: 'Поиск' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Разделы' }).getByRole('link', { name: 'Задачи' })).toBeVisible()
  } finally {
    await page.request.put('/api/settings/general', { data: before })
    // The browser remembers the language too; the next test starts in English.
    await page.evaluate(() => localStorage.removeItem('anemo.language'))
  }
})
