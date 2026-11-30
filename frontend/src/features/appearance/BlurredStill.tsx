/**
 * A picture behind the app, blurred once into a canvas instead of with a live CSS
 * `filter: blur()` on the full-screen layer (which the browser may redo whenever anything
 * over it changes). Redrawn only when the picture, the blur or the window's size changes.
 *
 * The canvas is smaller than the window by about blur / 6 (a blurred picture loses
 * nothing at a lower resolution), and CSS stretches it back.
 */
import { useEffect, useRef } from 'react'
import type { Background } from './apply'

type Fit = Background['fit']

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

/** A picture (by its URL) blurred once into a canvas that fills its parent. */
export function BlurredImage({ src, fit, blur, testId }: { src: string; fit: Fit; blur: number; testId?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const img = new Image()
    let cancelled = false
    const paint = () => {
      if (!cancelled && img.naturalWidth) paintBlurred(canvas, img, img.naturalWidth, img.naturalHeight, fit, blur)
    }
    img.onload = paint
    img.src = src
    let frame = 0
    const onResize = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(paint)
    }
    window.addEventListener('resize', onResize)
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', onResize)
    }
  }, [src, fit, blur])
  return <canvas ref={ref} aria-hidden className="app-background-media h-full w-full" data-testid={testId} data-src={src} />
}
