/**
 * A page whose header is not the app's top bar (a chat: its header is inside the
 * conversation's card) gives the Island its row here. The Island then sits on that row:
 * centred on it, at the height of its title, and as wide as the room up to the row's
 * buttons allows (the element marked `data-island-end`).
 */
import { useSyncExternalStore } from 'react'

let anchor: HTMLElement | null = null
const listeners = new Set<() => void>()

/** A ref callback for the header row (null when it goes). */
export function setIslandAnchor(el: HTMLElement | null) {
  if (anchor === el) return
  anchor = el
  listeners.forEach((l) => l())
}

function subscribe(onChange: () => void) {
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
  }
}

export function useIslandAnchor(): HTMLElement | null {
  return useSyncExternalStore(subscribe, () => anchor)
}

/** The space kept free between the Island and the row's buttons. */
const GAP = 8

export interface AnchorBox {
  /** The row's box, from the top left of `column`. */
  top: number
  left: number
  right: number
  height: number
  /** How wide the Island may be, centred on the row, without reaching the buttons. */
  room: number
}

/** Where the anchor row is within the column, and the room it leaves for the Island. */
export function anchorBox(row: HTMLElement, column: HTMLElement): AnchorBox {
  const r = row.getBoundingClientRect()
  const c = column.getBoundingClientRect()
  const centre = r.left + r.width / 2
  const end = row.querySelector<HTMLElement>('[data-island-end]')
  const buttonsStart = end && end.offsetWidth > 0 ? end.getBoundingClientRect().left : r.right
  return {
    top: r.top - c.top,
    left: r.left - c.left,
    right: c.right - r.right,
    height: r.height,
    room: Math.max(0, Math.floor(2 * (buttonsStart - centre) - 2 * GAP)),
  }
}
