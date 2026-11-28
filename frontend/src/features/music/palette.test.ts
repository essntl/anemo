import { describe, expect, it } from 'vitest'
import { parseHex, toOklab } from '@/lib/color'
import { chroma, extractPalette, withoutBars, type Palette } from './palette'
import { picture, whiteRedBlack, type Picture } from './testPictures'

const of = ({ data, width, height }: Picture): Palette => extractPalette(data, width, height)!

/** Each channel within a few steps: merging and rounding move a colour a little. */
function expectNear(actual: string | null, expected: string, within = 8) {
  const [a, e] = [parseHex(actual!)!, parseHex(expected)!]
  for (const channel of ['r', 'g', 'b'] as const) {
    expect(Math.abs(a[channel] - e[channel]), `${actual} is not near ${expected}`).toBeLessThanOrEqual(within)
  }
}

describe('the palette of a cover', () => {
  it('takes the colours of a white, red and black cover, not some other hue', () => {
    const palette = of(whiteRedBlack())
    expectNear(palette.dominant, '#f6f4f3')
    expectNear(palette.vibrant, '#c8161d')
    expectNear(palette.second, '#c8161d') // never a grey, when the cover has a colour
  })

  it('picks the main colour, the strongest one and another tone of a colourful cover', () => {
    const palette = of(picture(48, 48, '#1d4f8c', ['#2f9e5b', 0, 30, 48, 14], ['#ff7a00', 30, 2, 12, 12]))
    expectNear(palette.dominant, '#1d4f8c')
    expectNear(palette.vibrant, '#ff7a00')
    expectNear(palette.second, '#2f9e5b')
  })

  it('takes a small strong detail as vibrant, but not a speck', () => {
    const detail = of(picture(48, 48, '#8a8a8a', ['#e0105a', 0, 0, 8, 8])) // 2.8 %
    expectNear(detail.vibrant, '#e0105a')
    const speck = of(picture(48, 48, '#8a8a8a', ['#e0105a', 0, 0, 3, 3])) // 0.4 %
    expect(speck.vibrant).toBeNull()
  })

  it('does not let a small detail take over the second tone', () => {
    const palette = of(picture(48, 48, '#1d4f8c', ['#e0105a', 0, 0, 6, 6])) // 1.6 %
    expect(palette.second).toBe(palette.dominant)
  })

  it('never calls near-white, near-black or grey vibrant', () => {
    const palette = of(picture(48, 48, '#fdfbf2', ['#070307', 0, 0, 20, 48], ['#7d7872', 20, 0, 10, 48]))
    expect(palette.vibrant).toBeNull()
  })

  it('gives a black-and-white cover greys', () => {
    const palette = of(picture(48, 48, '#e8e8e8', ['#202020', 0, 0, 48, 16], ['#808080', 0, 40, 48, 8]))
    expect(palette.vibrant).toBeNull()
    expectNear(palette.dominant, '#e8e8e8')
    expectNear(palette.second, '#202020')
    for (const colour of [palette.dominant, palette.second]) expect(chroma(toOklab(parseHex(colour)!))).toBeLessThan(0.01)
  })

  it('gives a one-colour picture that colour everywhere', () => {
    const palette = of(picture(8, 8, '#336699'))
    expect(palette.second).toBe(palette.dominant)
    expectNear(palette.vibrant, '#336699')
  })

  it('merges shades that look alike into one colour', () => {
    const shades = picture(48, 48, '#b01020', ['#b41424', 0, 0, 48, 16], ['#ac0c1c', 0, 16, 48, 16], ['#2050c0', 0, 32, 48, 10])
    expectNear(of(shades).dominant, '#b01020')
  })

  it('has nothing to say about an empty or see-through picture', () => {
    expect(extractPalette(new Uint8ClampedArray(0), 0, 0)).toBeNull()
    expect(extractPalette(new Uint8ClampedArray(16 * 4), 4, 4)).toBeNull()
    expect(extractPalette(new Uint8ClampedArray(8), 4, 4)).toBeNull()
  })
})

describe('black bars', () => {
  it('are cut from the top and bottom of a 4:3 thumbnail', () => {
    // hqdefault: a 16:9 picture in 4:3, an eighth black above and below.
    const letterboxed = picture(48, 36, '#050505', ['#d8c020', 0, 5, 48, 26])
    expect(withoutBars(letterboxed.data, 48, 36)).toEqual({ x0: 0, x1: 48, y0: 5, y1: 31 })
    const palette = of(letterboxed)
    expectNear(palette.dominant, '#d8c020')
    expect(palette.second).toBe(palette.dominant)
  })

  it('are cut from the sides of a square cover in a wide frame', () => {
    const pillarboxed = picture(48, 27, '#000000', ['#2f9e5b', 11, 0, 26, 27])
    expect(withoutBars(pillarboxed.data, 48, 27)).toEqual({ x0: 11, x1: 37, y0: 0, y1: 27 })
    expectNear(of(pillarboxed).dominant, '#2f9e5b')
  })

  it('must come in pairs: a black area on one side is part of the picture', () => {
    const half = picture(48, 48, '#c02020', ['#000000', 0, 0, 48, 12])
    expect(withoutBars(half.data, 48, 48)).toEqual({ x0: 0, x1: 48, y0: 0, y1: 48 })
  })

  it('leave a dark cover dark', () => {
    const dark = picture(48, 48, '#08060c', ['#4a1d6e', 20, 20, 8, 8])
    const palette = of(dark)
    expectNear(palette.dominant, '#08060c')
    expectNear(palette.vibrant, '#4a1d6e')
    expect(extractPalette(picture(16, 16, '#000000').data, 16, 16)).toEqual({ dominant: '#000000', vibrant: null, second: '#000000' })
  })
})
