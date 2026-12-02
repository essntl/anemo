/** When an animated background may move (AppBackground.tsx). */
import { useSyncExternalStore } from 'react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import type { Background } from './apply'

export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'
export const PHONE = '(pointer: coarse), (max-width: 767px)'

/** The window has been in the background this long: decoration stops. */
export const UNFOCUSED_MS = 30_000
/** Nobody has touched the mouse, keyboard or screen for this long: decoration stops. */
export const IDLE_MS = 120_000

function subscribeVisibility(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

/** False while the tab is in the background (another tab, a minimised window, a locked phone). */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== 'hidden')
}

/** Should an animated background stand still now? */
export function useStill(background: Background): boolean {
  const reduced = useMediaQuery(REDUCED_MOTION)
  const phone = useMediaQuery(PHONE)
  return reduced || (phone && !background.animate_on_phones)
}

// ---- Is someone looking? ---------------------------------------------------------------

/**
 * Whether someone is plausibly looking at the window: it has had focus in the last 30 s
 * and input in the last 2 min. One timer at a time, no polling: input only records the
 * time, and the timer checks it when it would run out.
 */
let attended = true
let lastInput = 0
let blurredAt: number | null = null
let timer: number | undefined
const listeners = new Set<() => void>()

function set(value: boolean) {
  if (value === attended) return
  attended = value
  listeners.forEach((l) => l())
}

function check() {
  window.clearTimeout(timer)
  timer = undefined
  const now = Date.now()
  const idleLeft = lastInput + IDLE_MS - now
  const blurLeft = blurredAt === null ? Infinity : blurredAt + UNFOCUSED_MS - now
  const left = Math.min(idleLeft, blurLeft)
  set(left > 0)
  if (left > 0 && left !== Infinity) timer = window.setTimeout(check, left + 50)
}

function onInput() {
  lastInput = Date.now()
  // Back from idle: move again at once. Otherwise the running timer re-checks later.
  if (!attended || timer === undefined) check()
}

function onFocus() {
  blurredAt = null
  onInput()
}

function onBlur() {
  blurredAt = Date.now()
  check()
}

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const

function subscribeAttention(onChange: () => void) {
  if (listeners.size === 0) {
    lastInput = Date.now()
    blurredAt = document.hasFocus() ? null : Date.now()
    for (const e of INPUT_EVENTS) window.addEventListener(e, onInput, { passive: true, capture: true })
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    attended = true
    check()
  }
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
    if (listeners.size > 0) return
    for (const e of INPUT_EVENTS) window.removeEventListener(e, onInput, { capture: true })
    window.removeEventListener('focus', onFocus)
    window.removeEventListener('blur', onBlur)
    window.clearTimeout(timer)
    timer = undefined
  }
}

/** False once the window has been unfocused for 30 s or without input for 2 min. */
export function useAttended(): boolean {
  return useSyncExternalStore(subscribeAttention, () => attended)
}
