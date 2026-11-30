/**
 * An animated gradient drawn on a small canvas (gradientDraw.ts) and stretched by CSS
 * to fill its parent: the app's background, or the preview in Settings > Appearance.
 *
 * It redraws from a timer (15 a second, 24 for "fast"), never every animation frame, and
 * only while `moving`. Standing still is one draw and no timer. The drift keeps its own
 * clock, which only runs while moving: it goes on from the same point, without a jump.
 */
import { useEffect, useRef } from 'react'
import { cn } from '@/lib/cn'
import { drawScene, driftAt, framesPerSecond, canvasSize, type Scene } from './gradientDraw'

/** The page colour the spots fade into: read from <html>, which the theme sets. */
export function pageColor(): string {
  return getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#eceef2'
}

export function GradientCanvas({ scene, moving, blur = 0, className, testId }: {
  scene: Scene
  moving: boolean
  /** The background's Blur in window pixels (drawn inside the canvas). */
  blur?: number
  className?: string
  testId?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Seconds of drift so far; survives pauses and re-renders.
  const clock = useRef(0)
  const latest = useRef({ scene, blur })
  latest.current = { scene, blur }

  // Size the canvas to its box's proportions, and draw.
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return // jsdom, or a browser without canvas: the page colour shows
      const { scene, blur } = latest.current
      drawScene(ctx, scene, driftAt(clock.current, scene.duration), blur, canvas.clientWidth)
    }
    const resize = () => {
      const size = canvasSize(canvas.clientWidth, canvas.clientHeight)
      if (canvas.width !== size.width || canvas.height !== size.height) {
        canvas.width = size.width
        canvas.height = size.height
      }
      draw()
    }
    resize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(canvas)

    let timer: number | undefined
    if (moving) {
      const step = 1000 / framesPerSecond(latest.current.scene)
      let last = performance.now()
      const tick = () => {
        const now = performance.now()
        // A late timer (a busy page) moves on by the real time, capped so a long stall
        // doesn't jump.
        clock.current += Math.min(now - last, 4 * step) / 1000
        last = now
        draw()
        timer = window.setTimeout(tick, step)
      }
      timer = window.setTimeout(tick, step)
    }
    return () => {
      observer?.disconnect()
      window.clearTimeout(timer)
    }
    // scene and blur are read through `latest`; a change redraws through the effect below.
  }, [moving])

  // A new look (colours, theme, blur) while standing still: one draw.
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    drawScene(ctx, scene, driftAt(clock.current, scene.duration), blur, canvas.clientWidth)
  }, [scene, blur])

  return <canvas ref={ref} aria-hidden className={cn('block h-full w-full', className)} data-testid={testId} data-moving={moving || undefined} />
}
