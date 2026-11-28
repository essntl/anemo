import { describe, expect, it } from 'vitest'
import { AA_TEXT, AA_UI, contrast, parseHex, toHex, toOklab } from '@/lib/color'
import { paletteLook, readableBackground, textContrast, trackGradient, underGlow, waveform } from './look'
import { chroma, extractPalette, type Palette } from './palette'
import { whiteRedBlack } from './testPictures'

/** Greys and the whole colour cube in coarse steps: covers can be any of these. */
const ANY: string[] = []
for (let r = 0; r <= 255; r += 51) for (let g = 0; g <= 255; g += 51) for (let b = 0; b <= 255; b += 51) ANY.push(toHex({ r, g, b }))

const lab = (hex: string) => toOklab(parseHex(hex)!)
const hue = (hex: string) => {
  const [, a, b] = lab(hex)
  return (Math.atan2(b, a) * 180) / Math.PI
}

describe('the look of a track', () => {
  it('is the same for a track every time, and differs between tracks', () => {
    expect(trackGradient('yt:abc')).toBe(trackGradient('yt:abc'))
    expect(trackGradient('yt:abc')).not.toBe(trackGradient('yt:xyz'))
    expect(waveform('yt:abc', 48)).toEqual(waveform('yt:abc', 48))
    expect(waveform('yt:abc', 48)).not.toEqual(waveform('yt:xyz', 48))
  })

  it('keeps the gradient dark enough for white text', () => {
    const lightness = [...trackGradient('some track').matchAll(/hsl\(\d+ \d+% (\d+)%\)/g)].map((m) => Number(m[1]))
    expect(lightness).toHaveLength(3)
    expect(Math.max(...lightness)).toBeLessThanOrEqual(36)
  })

  it('falls back to the accent without a track', () => {
    expect(trackGradient(null)).toContain('var(--accent)')
  })

  it('gives as many bars as asked for, each between 0.2 and 1', () => {
    const bars = waveform('yt:abc', 60)
    expect(bars).toHaveLength(60)
    expect(Math.min(...bars)).toBeGreaterThanOrEqual(0.2)
    expect(Math.max(...bars)).toBeLessThanOrEqual(1)
    expect(waveform(null, 4)).toHaveLength(4)
  })
})

describe('the contrast clamp', () => {
  it('darkens any colour until the panel’s text passes WCAG AA on it, glow included', () => {
    for (const colour of ANY) {
      const clamped = readableBackground(colour)
      expect(textContrast(clamped), `${colour} → ${clamped}`).toBeGreaterThanOrEqual(AA_TEXT)
      // The title (solid white) has even more.
      expect(contrast('#ffffff', underGlow(clamped))).toBeGreaterThanOrEqual(AA_TEXT)
    }
  })

  it('leaves a colour that is already dark enough alone', () => {
    expect(readableBackground('#1a1030')).toBe('#1a1030')
    expect(readableBackground('#ffffff')).not.toBe('#ffffff')
  })

  it('counts the blurred cover: a white spot of it lightens the colour', () => {
    expect(contrast(underGlow('#202020'), '#000000')).toBeGreaterThan(contrast('#202020', '#000000'))
  })
})

describe('the look from a cover', () => {
  const palettes: Palette[] = ANY.map((dominant, i) => ({
    dominant,
    second: ANY[(i * 7 + 3) % ANY.length],
    vibrant: i % 5 === 0 ? null : ANY[(i * 13 + 11) % ANY.length],
  }))

  it('keeps every colour readable for white text, whatever the cover', () => {
    for (const palette of palettes) {
      const { stops, background } = paletteLook(palette)
      for (const stop of stops) {
        expect(textContrast(stop), `${JSON.stringify(palette)}: ${stop}`).toBeGreaterThanOrEqual(AA_TEXT)
      }
      // Nothing else is painted: every colour in the gradient is one of the checked stops.
      for (const [colour] of background.matchAll(/#[0-9a-f]{6}/g)) expect(stops).toContain(colour)
    }
  })

  it('gives controls a colour that stands out on all of the gradient', () => {
    for (const palette of palettes) {
      const { accent, stops } = paletteLook(palette)
      for (const stop of stops) {
        expect(contrast(accent!, underGlow(stop)), JSON.stringify(palette)).toBeGreaterThanOrEqual(AA_UI)
      }
      // And a black icon reads on it (the active shuffle and repeat buttons).
      expect(contrast(accent!, '#000000')).toBeGreaterThanOrEqual(AA_TEXT)
    }
  })

  it('turns a white, red and black cover into a red panel', () => {
    const { data, width, height } = whiteRedBlack()
    const { stops, accent } = paletteLook(extractPalette(data, width, height)!)
    const red = hue('#c8161d')
    for (const colour of [...stops, accent!]) expect(Math.abs(hue(colour) - red), colour).toBeLessThan(20)
    // A deep base with a hint of red, and a clearly red corner.
    expect(chroma(lab(stops[0]))).toBeLessThan(0.06)
    expect(chroma(lab(stops[3]))).toBeGreaterThan(0.1)
  })

  it('goes from a deep tone at the top to a lighter one in the corner', () => {
    const { stops } = paletteLook({ dominant: '#e0e040', second: '#3070d0', vibrant: '#d02070' })
    expect(lab(stops[0])[0]).toBeLessThan(lab(stops[3])[0])
    expect(lab(stops[0])[0]).toBeLessThanOrEqual(0.31)
  })

  it('keeps a black-and-white cover grey, with white controls', () => {
    const { stops, accent } = paletteLook({ dominant: '#f0f0f0', second: '#101010', vibrant: null })
    expect(accent).toBe('#ffffff')
    for (const stop of stops) expect(chroma(lab(stop))).toBeLessThan(0.005)
  })
})
