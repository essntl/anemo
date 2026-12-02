import { useEffect } from 'react'

/**
 * Where page headers go: the two parts of the app's top bar. The bar registers them
 * here and <PageHeader> draws into them.
 */
/** The two parts of the app's top bar that a page fills, once the bar is on the page. */
export type Slots = { start: HTMLElement | null; end: HTMLElement | null }
let slots: Slots = { start: null, end: null }
const listeners = new Set<() => void>()
export const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function setSlot(key: keyof Slots, el: HTMLElement | null) {
  if (slots[key] === el) return
  slots = { ...slots, [key]: el }
  listeners.forEach((l) => l())
}
/** Refs for the top bar's two parts (TopBar in app/mobileNav.tsx): where page headers go. */
export const topBarStart = (el: HTMLElement | null) => setSlot('start', el)
export const topBarEnd = (el: HTMLElement | null) => setSlot('end', el)
export const getSlots = () => slots

/**
 * The page's content column ('content' 960 px, 'wide' 960 px and 1320 px from 2xl, 'chat'
 * 760 px), set by <PageBody> while it
 * is on the page; null when the page uses the full width or lays itself out. The top bar
 * lines its title and buttons up with that column.
 */
export type PageColumn = 'content' | 'wide' | 'chat' | null
let column: PageColumn = null
const columnListeners = new Set<() => void>()
export const subscribeColumn = (listener: () => void) => {
  columnListeners.add(listener)
  return () => { columnListeners.delete(listener) }
}
export const getColumn = () => column
export function setColumn(next: PageColumn) {
  if (column === next) return
  column = next
  columnListeners.forEach((l) => l())
}

/**
 * Tells the top bar which column the page's content is in, so the title and buttons line
 * up with it: for a page that lays out its own column (the new chat page) instead of
 * using <PageBody>.
 */
export function usePageColumn(column: PageColumn) {
  useEffect(() => {
    setColumn(column)
    return () => setColumn(null)
  }, [column])
}
