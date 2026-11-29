import { useToday } from '@/hooks/useNow'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { CalendarClock } from 'lucide-react'
import { inScope, useScope } from '@/app/projectStore'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { useOccurrencesIn } from '@/features/calendar/api'
import { useTasks } from '@/features/tasks/api'
import { dayOf, formatDay } from '@/features/tasks/dates'
import { dayRange, timeOf } from '../dates'
import { useEmptyNote } from '../emptyWidget'
import type { WidgetLayout } from '../layout'
import { type UpcomingItem, upcomingItems, upcomingWindow } from '../upcoming'
import { ROWS } from './rows'
import { MoreLink, WidgetHeader } from './parts'

/**
 * Upcoming: the next 7 days of events and dated tasks, by day. `afterToday`: the Today
 * widget is shown, so this starts tomorrow (the rule is in upcoming.ts).
 */
export function UpcomingWidget({ item, afterToday = false }: { item: WidgetLayout; afterToday?: boolean }) {
  const scope = useScope()
  const day = useToday()
  const range = useMemo(() => dayRange(new Date(day), 8), [day])
  const events = useOccurrencesIn(range, scope)
  const tasks = useTasks()
  const today = dayOf(new Date(day))
  const items = useMemo(() => {
    const { first, last } = upcomingWindow(today, afterToday)
    const all: UpcomingItem[] = [
      ...(events.data ?? []).map((e) => {
        const day = e.all_day ? (e.start_date ?? dayOf(new Date(e.start_at))) : dayOf(new Date(e.start_at))
        return { key: `e-${e.id}-${e.start_at}`, day, time: e.all_day ? '' : timeOf(e.start_at), title: e.title, to: `/calendar?date=${day}`, color: e.color ?? undefined }
      }),
      ...(tasks.data ?? [])
        .filter((t) => t.due_date && t.due_date >= first && t.due_date <= last && t.status !== 'done' && t.status !== 'cancelled')
        .filter((t) => inScope(scope, t.project_id))
        .map((t) => ({ key: `t-${t.id}`, day: t.due_date!, time: t.due_time?.slice(0, 5) ?? '', title: t.title, to: `/tasks?task=${t.id}`, task: true })),
    ]
    return upcomingItems(all, today, afterToday)
  }, [events.data, tasks.data, scope, today, afterToday])

  const empty = events.isSuccess && tasks.isSuccess && items.length === 0
  // A phone folds it to one line while there is nothing.
  const emptyText = afterToday ? t('Nothing coming up after today.') : t('Nothing in the next 7 days.')
  useEmptyNote(empty ? emptyText : null)
  const rows = ROWS[item.h] + 1
  const shown = items.slice(0, rows)
  const wide = item.w > 1
  const days = [...new Set(shown.map((i) => i.day))]
  return (
    <>
      <WidgetHeader title={t('Upcoming')} icon={<CalendarClock />} to="/calendar" />
      <div className="flex-1 px-2 pb-3">
        {empty && (
          <p className="px-2 py-2 text-[13px] text-muted">{emptyText}</p>
        )}
        <div className={cn(wide && 'grid grid-cols-2 gap-x-3')}>
          {days.map((day) => (
            <section key={day} className="mb-1">
              <h3 className="px-2 pt-1 text-[11px] font-semibold uppercase tracking-wider text-subtle">{formatDay(day, today)}</h3>
              <ul>
                {shown.filter((i) => i.day === day).map((i) => (
                  <li key={i.key}>
                    <Link to={i.to} className="flex items-center gap-2.5 rounded-control px-2 py-1 hover:bg-surface-hover">
                      <span className={cn('h-4 w-1 shrink-0 rounded-full', i.task && 'border border-dashed border-border-strong')}
                        style={i.task ? undefined : { background: i.color ?? 'var(--accent)' }} />
                      <span className="min-w-0 flex-1 truncate text-[13px]">{i.title}</span>
                      {i.time && <span className="shrink-0 text-[11.5px] text-muted tabular-nums">{i.time}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <MoreLink to="/calendar" count={items.length - shown.length} />
      </div>
    </>
  )
}
