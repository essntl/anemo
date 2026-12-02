import { expect, type Page, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * The power guard (spec 33 §1.7, docs/perf/power.md): with an animated gradient and glass,
 * - in power Saver (a battery that is discharging) nothing loops and the background
 *   canvas isn't redrawn at all;
 * - with full power the canvas is redrawn at most ~16 times a second;
 * - with Blur off (the default) no element has a backdrop-filter.
 *
 * The appearance is kept on this device only, so other tests keep the server's look.
 * Redraws are counted by wrapping the 2D context's setTransform, which drawScene calls
 * once per frame (features/appearance/gradientDraw.ts).
 */

signOutAfterEach()

async function setUp(page: Page, { charging, blur }: { charging: boolean; blur: boolean }) {
  await page.addInitScript(({ charging, blur }) => {
    localStorage.setItem('anemo.appearance.thisDevice', '1')
    localStorage.setItem('aiw.appearance', JSON.stringify({
      mode: 'dark',
      glass: true,
      glass_blur: blur,
      power_mode: 'auto',
      background: { kind: 'gradient', gradient: 'aurora', dim: 35, blur: 0 },
    }))
    // Chromium's Battery API, as a laptop on battery (or on its charger) answers it.
    const battery = Object.assign(new EventTarget(), { charging, level: 0.5, chargingTime: Infinity, dischargingTime: 3600 })
    Object.defineProperty(navigator, 'getBattery', { configurable: true, value: () => Promise.resolve(battery) })
    const w = window as unknown as { __bgDraws: number }
    w.__bgDraws = 0
    const real = CanvasRenderingContext2D.prototype.setTransform
    CanvasRenderingContext2D.prototype.setTransform = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (this.canvas.dataset.testid === 'app-gradient') w.__bgDraws++
      return (real as (...a: unknown[]) => void).apply(this, args)
    } as typeof real
  }, { charging, blur })
}

const draws = (page: Page) => page.evaluate(() => (window as unknown as { __bgDraws: number }).__bgDraws)

/** Animations that loop for ever and are playing now (CSS and Web Animations). */
const endless = (page: Page) =>
  page.evaluate(() =>
    document.getAnimations()
      .filter((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations === Infinity)
      .map((a) => (a.effect as KeyframeEffect | null)?.target?.className?.toString() ?? '?'),
  )

const blurred = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('*')]
      .filter((el) => {
        const cs = getComputedStyle(el)
        const value = cs.backdropFilter || (cs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || 'none'
        return value !== 'none'
      })
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}`),
  )

test('on battery: nothing loops and the background is drawn once', async ({ page }) => {
  await setUp(page, { charging: false, blur: true })
  await login(page)
  await page.goto('/home')
  await expect(page.locator('html')).toHaveAttribute('data-power', 'saver')
  await expect(page.getByTestId('app-gradient')).toBeAttached()
  // Saver turns the blur off even with the switch on.
  await expect(page.locator('html')).toHaveAttribute('data-blur', 'off')
  await page.waitForTimeout(500)
  const before = await draws(page)
  await page.waitForTimeout(3000)
  expect(await draws(page), 'background redraws in 3 s').toBe(before)
  expect(await endless(page)).toEqual([])
  expect(await blurred(page)).toEqual([])
})

test('plugged in: the background moves, at most ~16 redraws a second', async ({ page }) => {
  await setUp(page, { charging: true, blur: false })
  await login(page)
  await page.goto('/home')
  await expect(page.locator('html')).toHaveAttribute('data-power', 'full')
  await expect(page.getByTestId('app-gradient')).toHaveAttribute('data-moving', 'true')
  const before = await draws(page)
  await page.waitForTimeout(2000)
  const perSecond = ((await draws(page)) - before) / 2
  expect(perSecond, 'redraws a second').toBeGreaterThan(5)
  expect(perSecond, 'redraws a second').toBeLessThanOrEqual(16)
})

test('blur off (the default): no element blurs what is behind it', async ({ page }) => {
  await setUp(page, { charging: true, blur: false })
  await login(page)
  for (const path of ['/home', '/tasks', '/settings/appearance']) {
    await page.goto(path)
    await expect(page.locator('html')).toHaveAttribute('data-blur', 'off')
    expect(await blurred(page), path).toEqual([])
  }
  // A dialog's overlay too (the command palette).
  await page.keyboard.press('Control+k')
  await expect(page.locator('[data-command-palette]')).toBeVisible()
  expect(await blurred(page)).toEqual([])
})

test('blur on and plugged in: the glass is frosted', async ({ page }) => {
  await setUp(page, { charging: true, blur: true })
  await login(page)
  await page.goto('/home')
  await expect(page.locator('html')).toHaveAttribute('data-blur', 'on')
  expect((await blurred(page)).length).toBeGreaterThan(0)
})
