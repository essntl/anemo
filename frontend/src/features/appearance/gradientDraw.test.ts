import { describe, expect, it } from 'vitest'
import { DEFAULT_BACKGROUND } from './apply'
import { canvasSize, drawScene, driftAt, easeInOut, framesPerSecond, sceneFor } from './gradientDraw'

const ACCENT = '#2a6df4'

/** A 2D context that records the colours its gradients and fills use. */
function recorder(width = 160, height = 100) {
  const colors: string[] = []
  const fills: unknown[] = []
  const gradient = { addColorStop: (_: number, c: string) => colors.push(c) }
  const ctx = {
    canvas: { width, height },
    save() {}, restore() {}, setTransform() {}, translate() {}, rotate() {}, scale() {},
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    fillRect() { fills.push(this.fillStyle) },
    fillStyle: '' as unknown,
    globalAlpha: 1,
    filter: 'none',
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, colors, fills, raw: ctx }
}

describe('sceneFor', () => {
  it('gives a preset its colours and the normal speed', () => {
    const scene = sceneFor({ ...DEFAULT_BACKGROUND, gradient: 'dusk' }, ACCENT, '#000000')
    expect(scene).toMatchObject({ kind: 'preset', colors: ['#ff7e5f', '#feb47b', '#7b4397'], duration: 48 })
  })

  it('gives a custom gradient its style, angle and speed', () => {
    const custom = { colors: ['#111111', '#222222'], style: 'linear', angle: 90, speed: 'slow' } as const
    const scene = sceneFor({ gradient: 'custom', custom_gradient: { ...custom, colors: [...custom.colors] } }, ACCENT, '#000000')
    expect(scene).toMatchObject({ kind: 'linear', angle: 90, duration: 90 })
  })
})

describe('drawScene', () => {
  it.each([2, 3, 4])('gives every drifting spot a colour with %i colours', (n) => {
    const colors = ['#111111', '#222222', '#333333', '#444444'].slice(0, n)
    const scene = sceneFor({ gradient: 'custom', custom_gradient: { colors, style: 'drift', angle: 135, speed: 'normal' } }, ACCENT, '#eceef2')
    const { ctx, colors: used } = recorder()
    drawScene(ctx, scene, 0)
    // Each of the four spots fades from its colour to the same colour, clear.
    const solid = used.filter((c) => c.startsWith('#'))
    expect(solid).toHaveLength(4)
    for (const c of colors) expect(solid).toContain(c)
    expect(used.filter((c) => c.startsWith('rgba(')).every((c) => c.endsWith(', 0)'))).toBe(true)
  })

  it('draws the bands with a veil of the page colour', () => {
    const scene = sceneFor({ gradient: 'custom', custom_gradient: { colors: ['#ff0000', '#0000ff'], style: 'linear', angle: 135, speed: 'slow' } }, ACCENT, '#eceef2')
    const { ctx, colors, fills } = recorder()
    drawScene(ctx, scene, 0.5)
    expect(colors).toEqual(['#ff0000', '#0000ff'])
    expect(fills.at(-1)).toBe('#eceef2')
  })

  it('blurs inside the canvas, scaled to its size', () => {
    const { ctx, raw } = recorder(160, 100)
    drawScene(ctx, sceneFor(DEFAULT_BACKGROUND, ACCENT, '#000000'), 0, 20, 1600)
    expect(raw.filter).toBe('blur(2.00px)')
  })
})

describe('timing', () => {
  it('eases in and out like CSS', () => {
    expect(easeInOut(0)).toBe(0)
    expect(easeInOut(1)).toBe(1)
    expect(easeInOut(0.5)).toBeCloseTo(0.5, 3)
    expect(easeInOut(0.1)).toBeLessThan(0.1)
  })

  it('drifts there and back', () => {
    expect(driftAt(0, 48)).toBe(0)
    expect(driftAt(48, 48)).toBe(1)
    expect(driftAt(24, 48)).toBeCloseTo(0.5, 3)
    expect(driftAt(72, 48)).toBeCloseTo(0.5, 3)
    expect(driftAt(96, 48)).toBe(0)
  })

  it('redraws at most 15 times a second, 24 for "fast"', () => {
    const fast = sceneFor({ gradient: 'custom', custom_gradient: { colors: ['#111111', '#222222'], style: 'drift', angle: 0, speed: 'fast' } }, ACCENT, '#000000')
    expect(framesPerSecond(sceneFor(DEFAULT_BACKGROUND, ACCENT, '#000000'))).toBe(15)
    expect(framesPerSecond(fast)).toBe(24)
  })

  it('keeps the window\'s proportions at 160 px on the longest side', () => {
    expect(canvasSize(1920, 1080)).toEqual({ width: 160, height: 90 })
    expect(canvasSize(390, 844)).toEqual({ width: 74, height: 160 })
  })
})
