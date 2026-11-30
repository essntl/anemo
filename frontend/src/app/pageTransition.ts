import type { To } from 'react-router'

/** The first part of a path, which names the page: `/code/abc` -> `code`, `/` -> ``. */
export function sectionOf(path: string): string {
  return path.split(/[?#]/)[0].split('/')[1] ?? ''
}

/**
 * Whether going to `to` from `current` (a pathname) stays on the same page, so the page
 * doesn't cross-fade (styles/app.css, `.page`): only the address after `?` or `#`
 * changes (tabs, filters, search as you type), or another item of the same page opens
 * (`/code/a` -> `/code/b`, `/settings/general` -> `/settings/pages`). The page's list
 * and frame stay where they are, and the item's own area fades in (`.swap-in`): when
 * the whole page faded out and in for that, switching items blinked.
 */
export function staysOnPage(to: To | null, current: string): boolean {
  if (to === null) return true
  const path = typeof to === 'string' ? to : to.pathname
  if (path === undefined || path === '' || path.startsWith('?') || path.startsWith('#')) return true
  const target = path.split(/[?#]/)[0]
  if (target === current) return true
  // A relative path (no leading slash) stays inside the current page.
  if (!target.startsWith('/')) return true
  return sectionOf(target) === sectionOf(current) && sectionOf(target) !== ''
}

/**
 * Pages that make their own entrance instead of the view transition when another page cross-fades
 * to them (`fade`): a chat. Its snapshot cost more than it showed: while the transition waited
 * for the new page, the browser drew no frame at all (React rendered the chat, the browser
 * pictured both pages), so opening a busy chat froze for a moment and then stuttered (spec 30
 * §3, running-chat performance). The chat rises in on its own instead (`.page-enter`, the same
 * page-in as the transition's), and React renders it between frames.
 */
export function entersOnItsOwn(path: string): boolean {
  return /^\/c\//.test(path)
}

/** Below this width a list and the item it opens take turns on the screen (spec 30 §3). */
export const STACKED = '(max-width: 1023px)'

/** How the page area moves for a navigation (styles/app.css, `html[data-nav]`). */
export type NavMotion = 'none' | 'fade' | 'push' | 'pop'

/* Pages whose items live under another address: a conversation (`/c/…`) opens from Chats. */
const LIST_OF: Record<string, string> = { c: 'chats' }

/** The page a path belongs to and how deep into it it is: `/chats` 1, `/c/abc` 2. */
function place(path: string): { section: string; depth: number } {
  const parts = path.split(/[?#]/)[0].split('/').filter(Boolean)
  const section = parts[0] ?? ''
  if (section in LIST_OF) return { section: LIST_OF[section], depth: parts.length + 1 }
  return { section, depth: parts.length }
}

/**
 * How the page moves going from `from` to `to` (pathnames):
 *  - another page: the page area cross-fades (`fade`), at every size;
 *  - deeper into the same page on a stacked screen (a phone or upright tablet, where the
 *    item replaces its list): the item slides in from the right (`push`), and back out
 *    (`pop`) when you go back up;
 *  - another item at the same depth, a tab or a filter, or on a wide screen where the list
 *    stays beside the item: the page stays (`none`); the item's own area fades (`.swap-in`).
 */
export function navMotion(from: string, to: string, stacked: boolean): NavMotion {
  if (from.split(/[?#]/)[0] === to.split(/[?#]/)[0]) return 'none'
  if (!stacked) return sectionOf(from) === sectionOf(to) ? 'none' : 'fade'
  const a = place(from)
  const b = place(to)
  if (a.section !== b.section || a.section === '') return 'fade'
  if (a.depth === b.depth) return 'none'
  return b.depth > a.depth ? 'push' : 'pop'
}
