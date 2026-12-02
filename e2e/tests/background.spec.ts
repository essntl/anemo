import { expect, type Page, test } from '@playwright/test'
import { login, signOutAfterEach } from './helpers'

/*
 * A background chosen in Settings > Appearance shows behind the app: the page area lets it
 * through, and so does the rail (desktop) with frosted glass. Checked on real pixels: a
 * fill painted over the background layer (as <body>'s page colour was after the no-flash
 * change) leaves the DOM looking right but the screen flat.
 *
 * The appearance is kept on this device only, so the other tests running meanwhile keep the
 * server's plain look. The background is a red custom gradient with no dim: easy to tell
 * from the theme's grey-blue page colour.
 */

signOutAfterEach()

async function useRedBackground(page: Page, glass: boolean) {
  await page.addInitScript((glass) => {
    localStorage.setItem('anemo.appearance.thisDevice', '1')
    localStorage.setItem('aiw.appearance', JSON.stringify({
      mode: 'light',
      glass,
      // The most see-through glass: tinted glass (no blur, the default) is 82 % opaque at
      // full strength, so the red shows through less than it did through frosted glass.
      glass_strength: 100,
      background: { kind: 'gradient', gradient: 'custom', dim: 0, blur: 0, custom_gradient: { colors: ['#ff0000', '#ff0000'], style: 'linear', angle: 135, speed: 'slow' } },
    }))
  }, glass)
}

/** A point in `area` where nothing inside it has a fill of its own (no card, no field). */
async function emptySpot(page: Page, area: string): Promise<{ x: number; y: number }> {
  const spot = await page.locator(area).first().evaluate((root) => {
    const box = root.getBoundingClientRect()
    for (let y = box.top + 8; y < box.bottom - 8; y += 12) {
      for (let x = box.left + 8; x < box.right - 8; x += 12) {
        let el = document.elementFromPoint(x, y)
        if (!el || !root.contains(el)) continue
        let clear = true
        for (; el && el !== root; el = el.parentElement) {
          const cs = getComputedStyle(el)
          if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' || el.matches('svg, svg *, img, canvas, video')) clear = false
        }
        // Not text either: a glyph under the point would change its colour.
        if (clear && !document.caretRangeFromPoint?.(x, y)?.startContainer.textContent?.trim()) return { x: Math.round(x), y: Math.round(y) }
      }
    }
    return null
  })
  expect(spot, `an empty spot in ${area}`).not.toBeNull()
  return spot!
}

/** The colour on screen at a point, read from a screenshot. */
async function pixel(page: Page, at: { x: number; y: number }): Promise<[number, number, number]> {
  const png = await page.screenshot({ clip: { x: at.x, y: at.y, width: 1, height: 1 }, scale: 'css', animations: 'disabled' })
  return page.evaluate(async (src) => {
    const img = new Image()
    img.src = src
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return [r, g, b] as [number, number, number]
  }, `data:image/png;base64,${png.toString('base64')}`)
}

/** Red shows through: clearly more red than blue (the page colour is a little blue). */
const reddish = ([r, , b]: [number, number, number], margin: number) => r - b > margin

/** `margin`: how much redder than blue; through glass (a white panel 82 % opaque) less. */
async function expectBackgroundAt(page: Page, area: string, margin = 30) {
  const at = await emptySpot(page, area)
  const rgb = await pixel(page, at)
  expect(reddish(rgb, margin), `${area} at ${at.x},${at.y} is rgb(${rgb.join(', ')}), not the background`).toBe(true)
}

async function open(page: Page, path: string) {
  await page.goto(path)
  await expect(page.getByTestId('app-background')).toBeAttached()
  await expect(page.locator('html')).toHaveAttribute('data-background', 'on')
}

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('a background shows behind the page area', async ({ page }) => {
    await useRedBackground(page, false)
    await login(page)
    for (const path of ['/home', '/tasks', '/settings/appearance']) {
      await open(page, path)
      await expectBackgroundAt(page, 'main.page')
    }
  })

  test('with frosted glass, the background shows through the rail too', async ({ page }) => {
    await useRedBackground(page, true)
    await login(page)
    await open(page, '/home')
    await expectBackgroundAt(page, 'main.page')
    await expectBackgroundAt(page, 'nav.glass', 15)
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a background shows behind the page area', async ({ page }) => {
    await useRedBackground(page, false)
    await login(page)
    for (const path of ['/home', '/settings/appearance']) {
      await open(page, path)
      await expectBackgroundAt(page, 'main.page')
    }
  })
})
