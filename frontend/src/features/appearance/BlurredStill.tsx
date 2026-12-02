/**
 * A picture behind the app, blurred once into a canvas instead of with a live CSS
 * `filter: blur()` on the full-screen layer (which the browser may redo whenever anything
 * over it changes). Redrawn only when the picture, the blur or the window's size changes.
 *
 * The canvas is smaller than the window by about blur / 6 (a blurred picture loses
 * nothing at a lower resolution), and CSS stretches it back.
 */
import { useEffect, useRef } from 'react'
import { type Fit, paintBlurred } from './stillDraw'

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
