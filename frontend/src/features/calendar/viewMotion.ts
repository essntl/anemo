import { flushSync } from 'react-dom'
import type { CalendarView } from './defaultView'

/*
 * How the calendar moves when what it shows changes (spec 30 §3, Artem's review of #164).
 *
 * FullCalendar swaps its view in place, in the same frame: fading the new view in after the
 * fact (as #164 first did) showed as a snap, since nothing of the old view was left to fade
 * out. So every change goes through one view transition: the browser keeps a picture of the
 * old view, the change is made (and its data loaded, see `settled`), and the two pictures
 * animate into each other. Only the calendar and its title (the dates) are named in it; the
 * rest of the page stays as it is. The CSS is in styles/app.css (`html[data-calendar-motion]`).
 *
 *   zoom-in   Month → Week → Day: the new view grows from 0.98, the old one to 1.02 as it fades
 *   zoom-out  back up: the reverse
 *   next      ›: the next days come in from the right, the old ones leave to the left
 *   prev      ‹: the other way
 *   fade      Agenda, Today when it is already shown, a day picked in the mini month
 *
 * With reduced motion every one of them is a cross-fade (still a fade, never a cut).
 */
export type CalendarMotion = 'zoom-in' | 'zoom-out' | 'next' | 'prev' | 'fade'

/** How far in each view is: Month shows the most, Day the least. Agenda is a list, not a zoom. */
const DEPTH: Partial<Record<CalendarView, number>> = { month: 0, week: 1, day: 2 }

export function viewMotion(from: CalendarView, to: CalendarView): CalendarMotion {
  const a = DEPTH[from]
  const b = DEPTH[to]
  if (a === undefined || b === undefined || a === b) return 'fade'
  return b > a ? 'zoom-in' : 'zoom-out'
}

/** Going to a day: from the right when it is later than what is shown, from the left when earlier. */
export function dateMotion(target: Date, shownStart: Date, shownEnd: Date): CalendarMotion {
  if (target >= shownEnd) return 'next'
  if (target < shownStart) return 'prev'
  return 'fade'
}

/** The longest a switch waits for the new view's data before it shows the view anyway. */
export const SETTLE_LIMIT_MS = 400

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Makes `change` (a FullCalendar call: changeView, prev, next, today, gotoDate) inside one
 * view transition of the given kind. `settled` (optional) resolves once the new view's data is
 * there; the new picture is taken after it, or after SETTLE_LIMIT_MS at the most, so the new
 * view is drawn with its events rather than filling in afterwards. Without view transitions
 * (an older browser) or while a dialog is open, the change is made at once.
 */
export function moveCalendar(motion: CalendarMotion, change: () => void, settled?: () => Promise<unknown>) {
  const root = document.documentElement
  if (typeof document.startViewTransition !== 'function' || document.querySelector('[role="dialog"]')) {
    change()
    return
  }
  // Not a navigation: how the last one moved (html[data-nav], app/router.tsx) doesn't apply.
  delete root.dataset.nav
  root.dataset.calendarMotion = motion
  const transition = document.startViewTransition(async () => {
    flushSync(change)
    // FullCalendar draws the new view on its own schedule (a task after the call).
    await wait(0)
    if (settled) await Promise.race([settled().catch(() => undefined), wait(SETTLE_LIMIT_MS)])
    await wait(0)
  })
  void transition.finished.finally(() => {
    if (root.dataset.calendarMotion === motion) delete root.dataset.calendarMotion
  })
}
