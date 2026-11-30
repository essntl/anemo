/**
 * Day plan in the Dynamic Island (docs/specs/31-day-plan.md §3): the timed task going on
 * ("Write the report · until 10:30", with a ring for how far it is) or the next one
 * ("Next: Call the bank at 15:30"). The Island shows it only while neither the focus timer
 * nor music uses it. When one task's time ends and the next one's begins, a short alert.
 */
import { CalendarClock } from 'lucide-react'
import { Ring } from '@/components/ui/Ring'
import type { Now } from './timeline'
import { planSummary } from './useDayPlanNow'

/** The plan in the closed Island. */
export function PlanCompact({ now }: { now: NonNullable<Now> }) {
  return (
    <span data-island-plan={now.kind} className="flex min-w-0 items-center gap-2">
      {now.kind === 'current' ? (
        <Ring progress={now.progress} size={18} stroke={3} color="var(--accent)" track="var(--island-track)" />
      ) : (
        <CalendarClock className="h-4 w-4 shrink-0 text-accent" aria-hidden />
      )}
      <span className="max-w-[200px] truncate text-sm font-medium sm:max-w-[280px]">{planSummary(now)}</span>
    </span>
  )
}
