/**
 * What a page change's pictures need to know about the two pages (styles/app.css), measured by
 * router.tsx before the old pictures are taken and after the update:
 *
 * - Where the old page's pictures go in a cross-fade. The page, and the chat panel, keep one
 *   view-transition-name for both pages, so the two pictures of each are added in one pair (no
 *   background showing through between them). The pair sits in the new page's box; the old
 *   picture is moved back to where the old page was, by the difference between the two boxes,
 *   so nothing jumps sideways when the Chats panel comes or goes (#172). Written as rules on the
 *   pseudo-elements themselves, in one <style> for the transition (not a variable every element
 *   would inherit).
 * - Whether the chat panel and the phone's tab bar are on one side only (they come or go) or on
 *   both: html[data-vt-panels] and html[data-vt-dock] say so to the CSS. (`:only-child` on the
 *   transition's pseudo-elements said it too, but made Chrome's renderer crash when a script read
 *   the style of one that wasn't there.)
 */

export interface Box {
  x: number
  y: number
}

export interface Boxes {
  page: Box | null
  panel: Box | null
  dock: boolean
}

const boxOf = (selector: string): Box | null => {
  const el = document.querySelector(selector)
  if (!el) return null
  const r = el.getBoundingClientRect()
  return r.width > 0 ? { x: r.x, y: r.y } : null
}

/** The page's and the chat panel's boxes now, and whether the phone's tab bar is there. */
export function measurePictures(): Boxes {
  return { page: boxOf('main.page'), panel: boxOf('main.page .chat-panel'), dock: boxOf('.tabbar') !== null }
}

const shift = (name: string, from: Box | null, to: Box | null): string => {
  if (!from || !to) return ''
  const dx = Math.round((from.x - to.x) * 10) / 10
  const dy = Math.round((from.y - to.y) * 10) / 10
  return dx || dy ? `::view-transition-old(${name}) { translate: ${dx}px ${dy}px; }\n` : ''
}

/** A part on both sides ('2'), only the old one ('out'), only the new one ('in'), or neither. */
export type Sides = '2' | 'out' | 'in' | null
const sides = (before: boolean, after: boolean): Sides => (before && after ? '2' : before ? 'out' : after ? 'in' : null)

/**
 * The rules that put the old pictures where the old page was (for a cross-fade), and on which
 * sides the chat panel and the tab bar are.
 */
export function placePictures(before: Boxes, after: Boxes): { css: string; panels: Sides; dock: Sides } {
  return {
    css: shift('page', before.page, after.page) + shift('chat-panel', before.panel, after.panel),
    panels: sides(before.panel !== null, after.panel !== null),
    dock: sides(before.dock, after.dock),
  }
}
