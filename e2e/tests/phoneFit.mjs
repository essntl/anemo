// What may not happen on a phone (spec 30 §2): nothing scrolls sideways or sticks out of the
// screen, except rows meant to (`.no-scrollbar`, `[data-scroll-row]`), code and tables.
// Shared by e2e/tests/mobile-fit.spec.ts and local sweeps.

/** The pages swept at phone widths. */
export const PHONE_PAGES = [
  '/', '/home', '/chats', '/chats?all=1', '/tasks', '/tasks?view=board', '/calendar', '/documents', '/files', '/code',
  '/notifications', '/focus', '/profile', '/music', '/runs', '/automations', '/agents', '/memory', '/activity',
  '/projects', '/settings', '/settings/general', '/settings/appearance', '/settings/pages', '/settings/daily-brief',
  '/settings/workspace', '/settings/providers', '/settings/permissions', '/settings/notifications', '/settings/usage', '/settings/advanced',
]

/** Runs in the page: a line per element that scrolls sideways or sticks out (empty: all fits). */
export function offenders() {
  const allowed = (el) => el.closest('.no-scrollbar, [data-scroll-row], pre, code, table')
  const name = (el) => {
    const label = el.getAttribute('aria-label') || el.getAttribute('data-testid') || (el.textContent || '').trim().slice(0, 40)
    return `<${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}> "${label}"`
  }
  const bad = []
  if (document.documentElement.scrollWidth > window.innerWidth + 1) bad.push(`the page is ${document.documentElement.scrollWidth}px wide`)
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden') continue
    const box = el.getBoundingClientRect()
    if (!box.width || !box.height) continue
    if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1 && !allowed(el)) {
      bad.push(`scrolls sideways by ${el.scrollWidth - el.clientWidth}px: ${name(el)}`)
    }
    if (box.right > window.innerWidth + 1 && !allowed(el)) {
      // Inside a box that clips or scrolls it, that box is what is checked.
      let held = false
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') { held = true; break }
      }
      if (!held) bad.push(`sticks out by ${Math.round(box.right - window.innerWidth)}px: ${name(el)}`)
    }
  }
  return [...new Set(bad)].slice(0, 15)
}
