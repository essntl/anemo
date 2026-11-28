/**
 * The colours of a cover, worked out from its pixels. Pure functions: artworkPalette.ts
 * loads the picture, look.ts turns the colours into the player's gradient.
 *
 * How the colours are picked:
 *  1. Black bars are cut off (a 4:3 video in a 16:9 thumbnail, a square cover between
 *     black sides): only bars that come in pairs, from opposite edges.
 *  2. The pixels are counted in small RGB bins, and bins that look alike (close in OKLab,
 *     where distance matches what the eye sees) are merged into a handful of colours.
 *  3. `dominant` is the one with the most pixels; `vibrant` the most saturated one that is
 *     more than a speck (near-white, near-black and grey don't count); `second` another
 *     tone for the gradient. A black-and-white cover has no vibrant colour.
 */
import { fromOklab, toHex, toOklab, type Lab } from '@/lib/color'

export interface Palette {
  /** The colour that covers the most of the picture. */
  dominant: string
  /** The most saturated colour that is more than a speck; null for a black-and-white cover. */
  vibrant: string | null
  /** Another tone of the picture, for the middle of the gradient. */
  second: string
}

/** A pixel of a black bar: no channel brighter than this (JPEG leaves bars not quite 0). */
const BAR_BLACK = 28
/** A row or column is part of a bar when this share of its pixels is that black. */
const BAR_SHARE = 0.92
/** Never cut more than this share from one edge: a mostly black cover stays a picture. */
const MAX_BAR = 0.3

/** Bins closer than this in OKLab count as one colour. */
const SAME_COLOUR = 0.09
/** `second` has to be at least this far from the colours already picked. */
const OTHER_TONE = 0.12

/** Shares of the picture a colour needs to be picked as vibrant, as a second tone… */
const VIBRANT_MIN_SHARE = 0.01
const SECOND_MIN_SHARE = 0.05
/** …and for the vibrant colour to also serve as the second tone. */
const VIBRANT_AS_SECOND_SHARE = 0.03

/** How colourful an OKLab colour is: 0 for greys, about 0.25 for a pure red. */
export const chroma = ([, a, b]: Lab) => Math.hypot(a, b)

const distance = (x: Lab, y: Lab) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])

/** Not grey, not nearly black, not nearly white. */
const isColourful = (c: Lab) => chroma(c) >= 0.07 && c[0] >= 0.25 && c[0] <= 0.92

interface Area {
  x0: number
  x1: number
  y0: number
  y1: number
}

/** How many lines to cut from each of two opposite edges: as long as both ends are black. */
function barSize(lines: number, isBar: (line: number) => boolean): number {
  const max = Math.floor(lines * MAX_BAR)
  let n = 0
  while (n < max && isBar(n) && isBar(lines - 1 - n)) n++
  return n
}

/** The picture without its black bars. */
export function withoutBars(data: ArrayLike<number>, width: number, height: number): Area {
  const black = (x: number, y: number) => {
    const i = (y * width + x) * 4
    return Math.max(data[i], data[i + 1], data[i + 2]) <= BAR_BLACK
  }
  const mostlyBlack = (length: number, at: (n: number) => boolean) => {
    let count = 0
    for (let n = 0; n < length; n++) if (at(n)) count++
    return count >= length * BAR_SHARE
  }
  const rows = barSize(height, (y) => mostlyBlack(width, (x) => black(x, y)))
  const inner = height - rows * 2
  // Columns are judged on what is left between the top and bottom bars.
  const columns = barSize(width, (x) => mostlyBlack(inner, (y) => black(x, y + rows)))
  return { x0: columns, x1: width - columns, y0: rows, y1: height - rows }
}

interface Cluster {
  lab: Lab
  count: number
}

/** The picture's main colours with how many pixels each has, the biggest first. */
function clusters(data: ArrayLike<number>, width: number, area: Area): Cluster[] {
  // First by 5 bits per channel, which is cheap and makes the next step small.
  const bins = new Map<number, { r: number; g: number; b: number; count: number }>()
  for (let y = area.y0; y < area.y1; y++) {
    for (let x = area.x0; x < area.x1; x++) {
      const i = (y * width + x) * 4
      if (data[i + 3] < 128) continue // see-through
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
      const bin = bins.get(key)
      if (bin) {
        bin.r += r
        bin.g += g
        bin.b += b
        bin.count++
      } else bins.set(key, { r, g, b, count: 1 })
    }
  }

  // Then bins that look alike are merged, the biggest bins first so they set the colours.
  const merged: Cluster[] = []
  for (const bin of [...bins.values()].sort((a, b) => b.count - a.count)) {
    const lab = toOklab({ r: bin.r / bin.count, g: bin.g / bin.count, b: bin.b / bin.count })
    const near = merged.find((c) => distance(c.lab, lab) < SAME_COLOUR)
    if (!near) {
      merged.push({ lab, count: bin.count })
      continue
    }
    const total = near.count + bin.count
    near.lab = near.lab.map((v, n) => (v * near.count + lab[n] * bin.count) / total) as Lab
    near.count = total
  }
  return merged.sort((a, b) => b.count - a.count)
}

/**
 * The palette of a picture given as RGBA bytes, row by row (a canvas's `ImageData`).
 * Null when there is nothing to see (empty or fully transparent).
 */
export function extractPalette(data: ArrayLike<number>, width: number, height: number): Palette | null {
  if (width < 1 || height < 1 || data.length < width * height * 4) return null
  const found = clusters(data, width, withoutBars(data, width, height))
  if (!found.length) return null
  const total = found.reduce((sum, c) => sum + c.count, 0)
  const share = (c: Cluster) => c.count / total

  const dominant = found[0]
  // Saturation counts most and area little (squared against a cube root), so a small strong
  // detail (orange on blue) wins over a large, quieter area.
  const strength = (c: Cluster) => chroma(c.lab) ** 2 * Math.cbrt(share(c))
  const vibrant = found
    .filter((c) => isColourful(c.lab) && share(c) >= VIBRANT_MIN_SHARE)
    .sort((a, b) => strength(b) - strength(a))[0] as Cluster | undefined

  const others = found.filter(
    (c) => share(c) >= SECOND_MIN_SHARE
      && distance(c.lab, dominant.lab) >= OTHER_TONE
      && (!vibrant || distance(c.lab, vibrant.lab) >= OTHER_TONE),
  )
  const second = vibrant
    // A colourful cover: another colour of it, else the vibrant one, never a grey.
    ? others.find((c) => isColourful(c.lab)) ?? (share(vibrant) >= VIBRANT_AS_SECOND_SHARE ? vibrant : dominant)
    : others[0] ?? dominant

  const hex = (c: Cluster) => toHex(fromOklab(c.lab))
  return { dominant: hex(dominant), vibrant: vibrant ? hex(vibrant) : null, second: hex(second) }
}
