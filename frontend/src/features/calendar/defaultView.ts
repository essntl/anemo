/** The calendar's views (the switch over the grid). */
export type CalendarView = 'month' | 'week' | 'day' | 'agenda'

/** A tablet upright: 768–1023px wide and taller than wide (spec 28 §4). */
export const PORTRAIT_TABLET_QUERY = '(min-width: 768px) and (max-width: 1023px) and (orientation: portrait)'

/**
 * The view the calendar opens in when nothing was chosen yet: a phone's agenda, the week
 * on a tablet upright (a month's cells are too narrow there to read an entry), the month
 * on wider screens.
 */
export function defaultView({ desktop, portraitTablet }: { desktop: boolean; portraitTablet: boolean }): CalendarView {
  if (!desktop) return 'agenda'
  return portraitTablet ? 'week' : 'month'
}
