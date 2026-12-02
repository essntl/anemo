import { useCallback, useEffect, useState } from 'react'

/**
 * Runs `fn` every `everyMs` while the page is visible (the side panel open and shown),
 * and once at once when it is shown again. A hidden panel wakes nothing.
 */
export function useVisibleInterval(fn: () => void, everyMs: number, enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    let id: number | undefined
    const start = () => {
      window.clearInterval(id)
      id = undefined
      if (document.visibilityState === 'hidden') return
      fn()
      id = window.setInterval(fn, everyMs)
    }
    start()
    document.addEventListener('visibilitychange', start)
    return () => {
      window.clearInterval(id)
      document.removeEventListener('visibilitychange', start)
    }
  }, [fn, everyMs, enabled])
}

/** The time, updated every `everyMs` while the panel is visible. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  const tick = useCallback(() => setNow(Date.now()), [])
  useVisibleInterval(tick, everyMs)
  return now
}
