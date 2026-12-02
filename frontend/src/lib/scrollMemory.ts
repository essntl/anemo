import { type RefObject, useEffect, useRef } from 'react'
/**
 * Where a scrolling view was left (spec 30 §1): a chat, a document, a Code job's log. Coming
 * back puts it there again. Only a position away from the end (or, for a document, away
 * from the top) is kept: the default (follow the end / start at the top) needs no memory.
 * Kept for this browser tab (sessionStorage), so a reload keeps it and a new tab starts fresh.
 */
const STORAGE_KEY = 'anemo.scroll'
const MAX = 100

function load(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}

let positions: Record<string, number> | null = null
const all = () => (positions ??= load())

/** Keep `top` for `key`; `null` forgets it (the view is at its default place). */
export function rememberScroll(key: string, top: number | null): void {
  const now = all()
  if (top === null ? !(key in now) : now[key] === top) return
  const { [key]: _old, ...rest } = now
  positions = top === null ? rest : Object.fromEntries([...Object.entries(rest).slice(-(MAX - 1)), [key, Math.round(top)]])
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(positions))
  } catch {
    // no storage: kept until the page is left
  }
}

/** The position kept for `key`, if any. */
export function recallScroll(key: string): number | undefined {
  return all()[key]
}

/** For tests: forget everything. */
export function resetScrollMemory(): void {
  positions = {}
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // nothing to forget
  }
}

/**
 * Puts a view back where it was once its content is tall enough: call `restore(el)` as the
 * content grows; it returns true once done (or given up: content that never gets that tall
 * after `patience` ms stays where it is).
 *
 * `fromEnd`: the position kept is the distance from the end (a chat, which is drawn from its
 * end, older messages added above it later), else from the top.
 */
export function scrollRestorer(key: string | undefined, patience = 2000, fromEnd = false) {
  let pending = key ? recallScroll(key) : undefined
  const started = Date.now()
  return {
    get pending() {
      return pending !== undefined
    },
    restore(el: HTMLElement): boolean {
      if (pending === undefined) return true
      const room = el.scrollHeight - el.clientHeight
      if (room >= pending) {
        el.scrollTop = fromEnd ? room - pending : pending
        pending = undefined
        return true
      }
      if (Date.now() - started > patience) pending = undefined
      return pending === undefined
    },
  }
}

/**
 * A view that starts at its top (a document): its ref goes on the scrolling element; it
 * opens where it was left (`key`, e.g. `doc:<id>`), once its content is tall enough.
 */
export function useRememberedScroll<T extends HTMLElement>(key: string | undefined): RefObject<T | null> {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !key) return
    const restorer = scrollRestorer(key)
    const onScroll = () => {
      if (!restorer.pending) rememberScroll(key, el.scrollTop > 0 ? el.scrollTop : null)
    }
    const tryRestore = () => {
      if (restorer.pending && restorer.restore(el)) observer?.disconnect()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(tryRestore)
    observer?.observe(el)
    if (el.firstElementChild) observer?.observe(el.firstElementChild)
    tryRestore()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [key])
  return ref
}

/**
 * A page that scrolls with the app's main area (not an element of its own): its ref goes on
 * an element inside the page; coming back to it (`key`, e.g. `page:profile`) puts the main
 * area where it was, once the page is tall enough.
 */
export function usePageScrollMemory<T extends HTMLElement>(key: string): RefObject<T | null> {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current?.closest('main')
    if (!el) return
    const restorer = scrollRestorer(key)
    const onScroll = () => {
      if (!restorer.pending) rememberScroll(key, el.scrollTop > 0 ? el.scrollTop : null)
    }
    const tryRestore = () => {
      if (restorer.pending && restorer.restore(el)) observer?.disconnect()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(tryRestore)
    if (ref.current) observer?.observe(ref.current)
    tryRestore()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [key])
  return ref
}
