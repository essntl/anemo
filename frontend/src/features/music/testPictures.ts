/** Synthetic pictures for the palette tests: RGBA bytes, painted in rectangles. */
import { parseHex } from '@/lib/color'

export interface Picture {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** A rectangle of one colour: x, y, width, height. */
export type Patch = [string, number, number, number, number]

export function picture(width: number, height: number, background: string, ...patches: Patch[]): Picture {
  const data = new Uint8ClampedArray(width * height * 4)
  for (const [colour, x, y, w, h] of [[background, 0, 0, width, height] as Patch, ...patches]) {
    const { r, g, b } = parseHex(colour)!
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set([r, g, b, 255], (row * width + col) * 4)
    }
  }
  return { data, width, height }
}

/** Mostly white with red and black, like a lot of anime art. */
export const whiteRedBlack = () => picture(48, 48, '#f6f4f3', ['#c8161d', 4, 4, 18, 30], ['#141012', 24, 10, 12, 36])
