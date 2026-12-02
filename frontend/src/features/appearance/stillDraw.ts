/**
 * Drawing a still picture blurred into a canvas (BlurredStill.tsx, AppBackground.tsx):
 * once per picture, blur and window size, instead of a live CSS filter.
 */
import type { Background } from './apply'

export type Fit = Background['fit']

/** The canvas's scale against the window for a blur in window pixels. */
export function stillScale(blur: number): number {
  return blur > 6 ? 6 / blur : 1
}

/** Draw `source` (natural size sw × sh) into ctx's canvas as CSS background-size would. */
export function drawFitted(ctx: CanvasRenderingContext2D, source: CanvasImageSource, sw: number, sh: number, fit: Fit, scale: number) {
  const { width: cw, height: ch } = ctx.canvas
  if (fit === 'tile') {
    const pattern = ctx.createPattern(source, 'repeat')
    if (!pattern) return
    pattern.setTransform(new DOMMatrix().scale(scale))
    ctx.fillStyle = pattern
    ctx.fillRect(0, 0, cw, ch)
    return
  }
  const k = fit === 'cover' ? Math.max(cw / sw, ch / sh) : Math.min(cw / sw, ch / sh)
  const w = sw * k
  const h = sh * k
  ctx.drawImage(source, (cw - w) / 2, (ch - h) / 2, w, h)
}

/** Paint `source` blurred: first sharp (so the blurred edge doesn't let the page through), then blurred over it. */
export function paintBlurred(canvas: HTMLCanvasElement, source: CanvasImageSource, sw: number, sh: number, fit: Fit, blur: number) {
  const scale = stillScale(blur)
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale))
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale))
  const ctx = canvas.getContext('2d')
  if (!ctx || sw === 0 || sh === 0) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  drawFitted(ctx, source, sw, sh, fit, scale)
  if (blur > 0 && 'filter' in ctx) {
    ctx.filter = `blur(${(blur * scale).toFixed(2)}px)`
    drawFitted(ctx, canvas, canvas.width, canvas.height, 'cover', 1)
    ctx.filter = 'none'
  }
}
