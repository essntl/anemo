/**
 * The look of the "now playing" panel: its gradient, the colour of its controls and the
 * bars of its scrubber.
 *
 * With a cover whose colours can be read (artworkPalette.ts), the gradient is built from
 * them: a deep tone of the cover's main colour at the top, a second tone below it and the
 * strongest colour glowing in the far corner. Without one (a radio stream, a picture that
 * doesn't load) the gradient comes from a hash of the track, so a track still always looks
 * the same. The bars are always from the hash: no audio is analysed.
 *
 * White text sits on all of it, so every colour of a cover's gradient is darkened until
 * that text passes WCAG AA, also where the blurred cover on top brightens it the most.
 */
import { AA_TEXT, AA_UI, contrast, fromOklab, parseHex, toHex, toOklab, WHITE, type Lab, type Rgb } from '@/lib/color'
import { chroma, type Palette } from './palette'

export interface PlayerLook {
  /** A CSS `background-image`. */
  background: string
  /** The colour of the progress bars and active buttons, from the cover; null: the usual ones. */
  accent: string | null
}

/** The blurred cover over the gradient (Settings > Music): how much shows, how darkened. */
export const GLOW = { opacity: 0.3, brightness: 0.45 }
/** The panel's secondary text (artist, times) is white at this opacity. */
export const SOFT_WHITE = 0.8

const rgb = (hex: string): Rgb => parseHex(hex) ?? { r: 0, g: 0, b: 0 }

/** `over` laid on `under` at `opacity`, as the browser blends them (in sRGB). */
function blend(over: Rgb, under: Rgb, opacity: number): Rgb {
  const channel = (o: number, u: number) => o * opacity + u * (1 - opacity)
  return { r: channel(over.r, under.r), g: channel(over.g, under.g), b: channel(over.b, under.b) }
}

/** The lightest a gradient colour can get on screen: under a white spot of the cover. */
export function underGlow(hex: string): string {
  const white = 255 * GLOW.brightness
  return toHex(blend({ r: white, g: white, b: white }, rgb(hex), GLOW.opacity))
}

/** The contrast of the panel's secondary text on a gradient colour, at its worst. */
export function textContrast(hex: string): number {
  const behind = underGlow(hex)
  return contrast(toHex(blend(rgb(WHITE), rgb(behind), SOFT_WHITE)), behind)
}

/** `hex`, darkened just as far as the panel's text needs to pass WCAG AA on it. */
export function readableBackground(hex: string): string {
  let colour = rgb(hex)
  while (textContrast(toHex(colour)) < AA_TEXT) colour = blend({ r: 0, g: 0, b: 0 }, colour, 0.04)
  return toHex(colour)
}

/** An OKLab colour at another lightness and saturation, in the same hue. */
function shade([, a, b]: Lab, lightness: number, saturation: number): string {
  const now = Math.hypot(a, b)
  const scale = now > 0 ? saturation / now : 0
  return toHex(fromOklab([lightness, a * scale, b * scale]))
}

/** More saturated than this, a large area gets loud. */
const MAX_BACKGROUND_CHROMA = 0.14

/** A palette colour as a background: its lightness held between `min` and `max`. */
function backgroundTone(colour: Lab, [min, max]: [number, number]): string {
  const lightness = Math.min(max, Math.max(min, colour[0]))
  return readableBackground(shade(colour, lightness, Math.min(chroma(colour), MAX_BACKGROUND_CHROMA)))
}

/**
 * The vibrant colour made light enough to stand out (WCAG 3:1 for controls) on every one
 * of the gradient's colours.
 */
function controlColour(vibrant: Lab, backgrounds: string[]): string {
  const saturation = Math.min(chroma(vibrant), 0.17)
  const behind = backgrounds.map(underGlow)
  for (let lightness = Math.max(vibrant[0], 0.72); lightness < 0.97; lightness += 0.02) {
    const candidate = shade(vibrant, lightness, saturation)
    if (behind.every((bg) => contrast(candidate, bg) >= AA_UI)) return candidate
  }
  return WHITE
}

/** The look made from a cover's colours. */
export function paletteLook(palette: Palette): PlayerLook & { stops: string[] } {
  const dominant = toOklab(rgb(palette.dominant))
  const second = toOklab(rgb(palette.second))
  const vibrant = palette.vibrant ? toOklab(rgb(palette.vibrant)) : null

  // A white, black or grey cover with some colour in it: the base takes a hint of that
  // colour, so the panel doesn't start out as plain grey.
  const base: Lab = vibrant && chroma(dominant) < 0.04
    ? toOklab(rgb(shade(vibrant, dominant[0], 0.035)))
    : dominant

  const top = backgroundTone(base, [0.2, 0.3])
  const middle = backgroundTone(second, [0.28, 0.4])
  const bottom = backgroundTone(vibrant ?? second, [0.36, 0.48])
  const corner = backgroundTone(vibrant ?? second, [0.42, 0.52])
  const stops = [top, middle, bottom, corner]

  return {
    // Every point of these gradients is a mix of readable colours, so it is readable too.
    background: `radial-gradient(115% 75% at 100% 100%, ${corner} 0%, ${corner}00 70%), linear-gradient(165deg, ${top} 0%, ${middle} 55%, ${bottom} 100%)`,
    accent: vibrant ? controlColour(vibrant, stops) : WHITE,
    stops,
  }
}

/** While the first cover is being read: neutral, so no unrelated colour flashes up. */
export const PENDING_BACKGROUND = 'linear-gradient(165deg, #17181c 0%, #2b2d33 100%)'

/** A small stable hash of a text (FNV-1a), as an unsigned 32-bit number. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * The gradient without a cover's colours: dark, in a hue from the track's hash (every stop
 * is at most 36% light). Without a track: the app's accent, darkened.
 */
export function trackGradient(seed: string | null | undefined): string {
  if (!seed) return 'linear-gradient(165deg, color-mix(in oklch, var(--accent), black 62%), color-mix(in oklch, var(--accent), black 30%))'
  const hue = hash(seed) % 360
  return `linear-gradient(165deg, hsl(${hue} 55% 16%) 0%, hsl(${(hue + 22) % 360} 58% 30%) 55%, hsl(${(hue + 58) % 360} 52% 34%) 100%)`
}

/** The heights (0.2 to 1) of the scrubber's bars: the same for a track every time. */
export function waveform(seed: string | null | undefined, bars: number): number[] {
  let state = hash(seed || 'anemo') || 1
  const next = () => {
    // xorshift32
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0xffffffff
  }
  const out: number[] = []
  let level = 0.6
  for (let i = 0; i < bars; i++) {
    // Each bar stays near the one before it, so the row reads as a wave and not as noise.
    level = Math.min(1, Math.max(0.2, level + (next() - 0.5) * 0.7))
    out.push(Math.round(level * 100) / 100)
  }
  return out
}
