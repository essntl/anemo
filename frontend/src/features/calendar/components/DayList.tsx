import type { EventInput } from '@fullcalendar/core'
import { CalendarDays, Square, SquareCheck } from 'lucide-react'
import { formatDay } from '@/features/tasks/dates'
import { cn } from '@/lib/cn'
import { dateLocale, t } from '@/lib/i18n'
import { SourceBadge } from '@/features/provenance/Provenance'
import { showsSource } from '../subscribed'
import type { Occurrence } from '../api'
import { colorOf, daysOf } from '../entries'

const TIME = { hour: '2-digit', minute: '2-digit', hour12: false } as const

/**
 * On a phone, under the month grid: what is on the chosen day. Tapping an entry
 * opens it, as tapping it in the calendar does.
 */
export function DayList({ day, entries, onOpen }: { day: string; entries: EventInput[]; onOpen: (entry: EventInput) => void }) {
  const onDay = entries
    .filter((e) => daysOf(e).includes(day))
    .sort((a, b) => Number(!a.allDay) - Number(!b.allDay) || String(a.start).localeCompare(String(b.start)))
  return (
    <section aria-label={t('On {day}', { day: formatDay(day) })} className="mt-3">
      <h2 className="px-1 pb-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">{formatDay(day)}</h2>
      {onDay.length === 0 ? (
        <p className="flex items-center gap-2 rounded-card border border-dashed border-border px-4 py-5 text-base text-muted">
          <CalendarDays className="h-4 w-4" /> {t('Nothing planned. Tap + to add something.')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {onDay.map((e) => {
            const color = colorOf(e)
            const task = e.extendedProps?.task as { status: string } | undefined
            const done = task && (task.status === 'done' || task.status === 'cancelled')
            const occurrence = e.extendedProps?.occurrence as Occurrence | undefined
            const synced = occurrence && showsSource(occurrence) ? occurrence : null
            return (
              // A synced event's badge sits beside the button, not in it: it is a link of its own.
              <li key={String(e.id)} className="relative">
                <button type="button" onClick={() => onOpen(e)}
                  className={cn('flex min-h-12 w-full items-center gap-3 rounded-card border border-border bg-card px-3 py-2 text-left press-row', synced && 'pr-28')}>
                  <span aria-hidden className={cn('h-8 w-1 shrink-0 rounded-full', !color && 'border border-dashed border-border-strong')}
                    style={color ? { backgroundColor: color } : undefined} />
                  <span className="w-12 shrink-0 text-sm tabular-nums text-muted">
                    {e.allDay ? t('All day') : new Date(String(e.start)).toLocaleTimeString(dateLocale() ?? [], TIME)}
                  </span>
                  <span className={cn('min-w-0 flex-1 line-clamp-2 text-base [overflow-wrap:anywhere]', done && 'text-muted line-through')}>
                    {task && (done
                      ? <SquareCheck aria-hidden className="mr-1.5 inline size-4 align-text-bottom" />
                      : <Square aria-hidden className="mr-1.5 inline size-4 align-text-bottom text-muted" />)}
                    {e.title}
                  </span>
                </button>
                {synced && <SourceBadge item={synced} className="absolute right-3 top-1/2 -translate-y-1/2" />}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
