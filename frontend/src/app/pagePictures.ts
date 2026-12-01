/**
 * What a page change's pictures need to know about the two pages (styles/app.css), measured by
 * router.tsx before the old pictures are taken and after the update: whether the phone's tab bar
 * is on one side only (it leaves, as a chat opens, or comes back) or on both.
 * html[data-vt-dock] says so to the CSS. (`:only-child` on the transition's pseudo-elements said
 * it too, but made Chrome's renderer crash when a script read the style of one that wasn't there.)
 */

/** Whether the phone's tab bar is there now. */
export function hasDock(): boolean {
  const el = document.querySelector('.tabbar')
  return el !== null && el.getBoundingClientRect().width > 0
}

/** On both sides ('2'), only the old one ('out'), only the new one ('in'), or neither. */
export type Sides = '2' | 'out' | 'in' | null

export function dockSides(before: boolean, after: boolean): Sides {
  return before && after ? '2' : before ? 'out' : after ? 'in' : null
}
