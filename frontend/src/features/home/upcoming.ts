/**
 * What the Upcoming widget lists: events and dated open tasks in a 7-day window, by day
 * and time.
 *
 * The rule for today: while the Today widget is on Home (shown in the current layout,
 * phone or wider), Upcoming starts tomorrow, since Today already lists today's tasks and
 * events. When Today is hidden (or its pages are off), Upcoming includes today again, so
 * nothing due today drops out of sight. Either way it ends 7 days after today: the next
 * 7 days counted from tomorrow, plus today when Today isn't shown (as it always was).
 */
import { addDays } from '@/features/tasks/dates'

export interface UpcomingItem {
  key: string
  /** The local day, YYYY-MM-DD. */
  day: string
  /** "09:30", or '' for all day / no time. */
  time: string
  title: string
  to: string
  color?: string
  task?: boolean
}

/** The first and last day (both included) Upcoming shows. */
export function upcomingWindow(today: string, afterToday: boolean): { first: string; last: string } {
  return { first: afterToday ? addDays(today, 1) : today, last: addDays(today, 7) }
}

/** The items in the window, sorted by day and then time (untimed first). */
export function upcomingItems(items: readonly UpcomingItem[], today: string, afterToday: boolean): UpcomingItem[] {
  const { first, last } = upcomingWindow(today, afterToday)
  return items.filter((i) => i.day >= first && i.day <= last).sort((a, b) => a.day.localeCompare(b.day) || a.time.localeCompare(b.time))
}
