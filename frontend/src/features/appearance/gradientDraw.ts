/**
 * Draws an animated gradient (gradients.ts) on a small canvas, which CSS stretches to the
 * window. The browser's smooth upscaling makes it soft for free, and a redraw touches
 * about 160 × 107 pixels instead of a layer three times the window's size. Until round 5
 * this was a CSS layer that rotated every frame under a CSS blur (docs/perf/power.md).
 *
 * The picture is the same as the old CSS one: a layer 1.8 × the window (it reached 40 %
 * past every edge) with soft spots (or bands), moved by
 * `translate(±8 %, ±5 %) rotate(0→20°) scale(1→1.1)` back and forth with ease-in-out.
 */
import { parseHex } from '@/lib/color'
import type { Background } from './apply'
import { colorsOf, SPEED_SECONDS, SPOTS } from './gradients'

/** The page colour the spots fade into: read from <html>, which the theme sets. */
export function pageColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#eceef2'
}

/** The canvas's longest side in pixels. */
export const CANVAS_LONG_SIDE = 160
/** How big the drawn layer is, against the window (the old `inset: -40%`). */
const LAYER = 1.8

export interface Scene {
  kind: 'preset' | 'drift' | 'linear'
  colors: string[]
  /** The page colour under the spots (--bg). */
  bg: string
  /** Degrees, for the linear bands. */
  angle: number
  /** Seconds for one sweep (then back the same way). */
  duration: number
}

export function sceneFor(background: Pick<Background, 'gradient' | 'custom_gradient'>, accent: string, bg: string): Scene {
  const colors = colorsOf(background, accent)
  if (background.gradient !== 'custom') return { kind: 'preset', colors, bg, angle: 135, duration: SPEED_SECONDS.normal }
  const custom = background.custom_gradient
  return { kind: custom.style, colors, bg, angle: custom.angle, duration: SPEED_SECONDS[custom.speed] }
}

/** Redraws a second while moving: more for "fast", where 15 would visibly step. */
export function framesPerSecond(scene: Scene): number {
  return scene.duration <= SPEED_SECONDS.fast ? 24 : 15
}

/** The canvas size for a window: the longest side CANVAS_LONG_SIDE, the window's proportions. */
export function canvasSize(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  const k = CANVAS_LONG_SIDE / Math.max(w, h)
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }
}

/** CSS `ease-in-out` (cubic-bezier(0.42, 0, 0.58, 1)) at x in 0..1. */
export function easeInOut(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  // Solve bezierX(t) = x by Newton's method, then return bezierY(t).
  const bx = (t: number) => 3 * (1 - t) * (1 - t) * t * 0.42 + 3 * (1 - t) * t * t * 0.58 + t * t * t
  const dx = (t: number) => 3 * (1 - t) * (1 - t) * 0.42 + 6 * (1 - t) * t * (0.58 - 0.42) + 3 * t * t * (1 - 0.58)
  let t = x
  for (let i = 0; i < 8; i++) {
    const d = dx(t)
    if (Math.abs(d) < 1e-6) break
    t -= (bx(t) - x) / d
    t = Math.min(1, Math.max(0, t))
  }
  return 3 * (1 - t) * t * t + t * t * t
}

/** Where the drift is (0 = start, 1 = end) after `seconds`: there and back, eased. */
export function driftAt(seconds: number, duration: number): number {
  const cycles = seconds / duration
  const n = Math.floor(cycles)
  const x = cycles - n
  return easeInOut(n % 2 === 0 ? x : 1 - x)
}

/** The colour with alpha 0 (so it fades into the page as CSS `transparent` does). */
function clear(color: string): string {
  const rgb = parseHex(color)
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)` : 'rgba(0, 0, 0, 0)'
}

/** A CSS radial-gradient(rx% ry% at x% y%, color, transparent 70%) on a w × h layer. */
function spot(ctx: CanvasRenderingContext2D, w: number, h: number, at: [number, number], size: number, color: string) {
  ctx.save()
  ctx.translate(at[0] * w, at[1] * h)
  ctx.scale(size * w, size * h)
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  g.addColorStop(0, color)
  g.addColorStop(0.7, clear(color))
  g.addColorStop(1, clear(color))
  ctx.fillStyle = g
  ctx.fillRect(-1, -1, 2, 2)
  ctx.restore()
}

function percent(at: string): [number, number] {
  const [x, y] = at.split(' ').map((v) => parseFloat(v) / 100)
  return [x, y]
}

/** The layer before it moves: w × h, drawn at 0,0. */
function drawLayer(ctx: CanvasRenderingContext2D, scene: Scene, w: number, h: number) {
  if (scene.kind === 'linear') {
    // CSS: the gradient line runs through the centre at `angle` (0° = up), as long as the
    // box's projection on it; the stops spread evenly. Then a veil of the page colour.
    const a = (scene.angle * Math.PI) / 180
    const len = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))
    const dx = (Math.sin(a) * len) / 2
    const dy = (-Math.cos(a) * len) / 2
    const g = ctx.createLinearGradient(w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy)
    scene.colors.forEach((c, i) => g.addColorStop(scene.colors.length === 1 ? 0 : i / (scene.colors.length - 1), c))
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = 0.45
    ctx.fillStyle = scene.bg
    ctx.fillRect(0, 0, w, h)
    ctx.globalAlpha = 1
    return
  }
  ctx.fillStyle = scene.bg
  ctx.fillRect(0, 0, w, h)
  // CSS paints the first listed gradient on top, so draw them last to first.
  if (scene.kind === 'preset') {
    const spots: [[number, number], number][] = [[[0.25, 0.3], 0.4], [[0.75, 0.25], 0.35], [[0.55, 0.75], 0.45]]
    for (let i = spots.length - 1; i >= 0; i--) spot(ctx, w, h, spots[i][0], spots[i][1], scene.colors[i % scene.colors.length])
  } else {
    for (let i = SPOTS.length - 1; i >= 0; i--) spot(ctx, w, h, percent(SPOTS[i]), 0.38, scene.colors[i % scene.colors.length])
  }
}

/**
 * Draw the scene at drift position `p` (0..1) on a canvas of the window's proportions,
 * with `blur` (window pixels, the background's Blur setting) `windowWidth` wide. `p` null
 * is the still picture: the layer as it is, not moved (as the CSS layer was with its
 * animation off).
 */
export function drawScene(ctx: CanvasRenderingContext2D, scene: Scene, p: number | null, blur = 0, windowWidth = 0) {
  const { width: cw, height: ch } = ctx.canvas
  const lw = cw * LAYER
  const lh = ch * LAYER
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.fillStyle = scene.bg
  ctx.fillRect(0, 0, cw, ch)
  // translate3d(-8%, -5%) → (8%, 5%) of the layer, rotate 0 → 20°, scale 1 → 1.1, about the centre.
  ctx.translate(cw / 2, ch / 2)
  if (p !== null) {
    ctx.translate(lw * (-0.08 + 0.16 * p), lh * (-0.05 + 0.1 * p))
    ctx.rotate((20 * p * Math.PI) / 180)
    ctx.scale(1 + 0.1 * p, 1 + 0.1 * p)
  }
  ctx.translate(-lw / 2, -lh / 2)
  // Blur in the canvas, never as a CSS filter on the full-screen layer. At this size it is
  // a pixel or two; the spots are soft already, so it changes little.
  const px = windowWidth > 0 ? (blur * cw) / windowWidth : 0
  if (px >= 0.25 && 'filter' in ctx) ctx.filter = `blur(${px.toFixed(2)}px)`
  drawLayer(ctx, scene, lw, lh)
  ctx.restore()
}
