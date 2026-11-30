/**
 * The background's tone: is what shows behind the page light or dark? Text that sits
 * right on the background (page titles, section labels, list rows that are not on a card)
 * takes the readable colour for it through html[data-bg-tone] (styles/appearance.css).
 *
 * The tone is worked out once per change: a picture is drawn to a small canvas and its
 * pixels averaged; a gradient from its colours. The dim layer (the page colour at the dim
 * strength) is mixed over either, as on screen.
 */
import { useEffect } from 'react'
import { luminance } from '@/lib/color'
import { useThemeStore } from '@/features/settings/theme'
import { type AppearanceAsset, assetUrl } from './api'
import type { Background } from './apply'
import { colorsOf } from './gradients'

export type Tone = 'light' | 'dark'

/** Light luminance is above this: dark text has the higher contrast (WCAG), else white. */
const SPLIT = Math.sqrt(1.05 * 0.05) - 0.05 // ≈ 0.179

export function toneOf(lum: number): Tone {
  return lum > SPLIT ? 'light' : 'dark'
}

/**
 * The luminance of a gradient as drawn by `.app-gradient` (styles/appearance.css): soft
 * spots over the page colour (about half each), or bands under a 45 % veil of it.
 */
export function gradientLuminance(background: Pick<Background, 'gradient' | 'custom_gradient'>, accent: string, pageLum: number): number {
  const colors = colorsOf(background, accent)
  const avg = colors.reduce((sum, c) => sum + luminance(c), 0) / colors.length
  const linear = background.gradient === 'custom' && background.custom_gradient.style === 'linear'
  return linear ? 0.45 * pageLum + 0.55 * avg : 0.5 * pageLum + 0.5 * avg
}

/** The dim layer: the page colour at `dim` (0–1) over the background. */
export function dimmed(lum: number, pageLum: number, dim: number): number {
  return dim * pageLum + (1 - dim) * lum
}

/** The average luminance of a picture (same-origin URL), from a 32×32 copy; null if it can't be read. */
async function pictureLuminance(src: string): Promise<number | null> {
  const img = new Image()
  img.src = src
  try {
    await img.decode()
  } catch {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, 32, 32)
  const data = ctx.getImageData(0, 0, 32, 32).data
  const lin = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  let sum = 0
  for (let i = 0; i < data.length; i += 4) sum += 0.2126 * lin(data[i]) + 0.7152 * lin(data[i + 1]) + 0.0722 * lin(data[i + 2])
  return sum / (data.length / 4)
}

/** The page colour's luminance now (apply.ts has set --bg on <html>). */
function pageLuminance(root: HTMLElement): number {
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim()
  if (/^#[0-9a-f]{6}$/i.test(bg)) return luminance(bg)
  return root.dataset.theme === 'dark' ? 0.005 : 0.85
}

/** Keeps html[data-bg-tone] in step with the background (none: the attribute is removed). */
export function useBackgroundTone(background: Background, asset: AppearanceAsset | null | undefined) {
  const accent = useThemeStore((s) => s.accent)
  const mode = useThemeStore((s) => s.mode)
  const tint = useThemeStore((s) => s.tint)
  const tintStrength = useThemeStore((s) => s.tint_strength)
  const assetId = asset?.id
  const media = asset?.media
  const poster = asset?.poster_url

  useEffect(() => {
    const root = document.documentElement
    let cancelled = false
    const set = (lum: number | null) => {
      if (cancelled) return
      if (lum === null) delete root.dataset.bgTone
      else root.dataset.bgTone = toneOf(dimmed(lum, pageLuminance(root), background.dim / 100))
    }
    if (background.kind === 'gradient') {
      set(gradientLuminance(background, accent, pageLuminance(root)))
    } else if (background.kind === 'upload' && assetId) {
      // A video: its first frame (made by the server); without one the theme's colours stay.
      const src = media === 'video' ? (poster ? assetUrl(assetId, { poster: true }) : null) : assetUrl(assetId)
      if (src) void pictureLuminance(src).then(set)
      else set(null)
    } else {
      set(null)
    }
    return () => {
      cancelled = true
    }
  }, [background, accent, mode, tint, tintStrength, assetId, media, poster])

  useEffect(() => () => {
    delete document.documentElement.dataset.bgTone
  }, [])
}
