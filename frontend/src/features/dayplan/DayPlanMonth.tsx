/**
 * The day plans of a month (docs/specs/31-day-plan.md §7), on the Profile page: each planned
 * day coloured by how much of its plan was done (days without a plan stay empty), and each
 * week's planned vs. done and focus time, with its summary. A day opens its day document.
 * The month arrows move like the calendar's (the old month leaves to one side, the new one
 * comes in from the other: features/calendar/viewMotion.ts). Every number comes from the
 * server (the plans, tasks and focus sessions). `focus={false}` (Focus switched off in
 * Settings → Pages) leaves the focus time out of the days and the weeks.
 */
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router'
import { CalendarCheck, ChevronLeft, ChevronRight, FileText } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { useToday } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { dateLocale, t } from '@/lib/i18n'
import { monthGrid } from '@/features/calendar/monthGrid'
import { moveCalendar } from '@/features/calendar/viewMotion'
import { formatMinutes } from '@/features/focus/api'
import { Section } from '@/features/stats/parts'
import { dayOf } from '@/features/tasks/dates'
import { dayHistoryQuery, useDayHistory } from './api'
import { levelOf } from './timeline'

/** The colour of a planned day (levelOf): more done, more accent. */
const LEVELS = [
  'color-mix(in oklab, var(--accent) 14%, var(--card))',
  'color-mix(in oklab, var(--accent) 35%, var(--card))',
  'color-mix(in oklab, var(--accent) 60%, var(--card))',
  'var(--accent)',
]

/** "2026-11" and back. */
export const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
const monthDate = (month: string) => new Date(`${month}-15T12:00:00`)
const shift = (month: string, by: number) => {
  const d = monthDate(month)
  return monthKey(new Date(d.getFullYear(), d.getMonth() + by, 15))
}

export function DayPlanMonth({ month, onMonth, note, focus = true }: { month: string; onMonth: (month: string) => void; note?: string; focus?: boolean }) {
  const today = dayOf(new Date(useToday()))
  const history = useDayHistory(month)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const shown = monthDate(month)
  const byDay = new Map((history.data?.days ?? []).map((d) => [d.day, d]))
  const cells = monthGrid(shown.getFullYear(), shown.getMonth())
  const weekdays = cells.slice(0, 7).map((d) => new Date(`${d}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'narrow' }))
  // The new month slides in with its data (or after a short wait at the most).
  const move = (by: number) => {
    const next = shift(month, by)
    moveCalendar(by > 0 ? 'next' : 'prev', () => onMonth(next), () => qc.fetchQuery(dayHistoryQuery(next)))
  }
  return (
    <Section title={t('Day plans')} icon={<CalendarCheck />}
      action={
        <div className="flex items-center gap-1">
          <span className="calendar-title mr-1 text-sm font-medium tabular-nums">{shown.toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' })}</span>
          <Button size="icon" variant="ghost" aria-label={t('Previous month')} onClick={() => move(-1)}><ChevronLeft className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" aria-label={t('Next month')} disabled={month >= today.slice(0, 7)} onClick={() => move(1)}><ChevronRight className="h-4 w-4" /></Button>
        </div>
      }>
      {note && <p className="-mt-1 mb-3 text-sm text-muted">{note}</p>}
      {history.isError && <p className="mb-2 text-sm text-error">{errorMessage(history.error)}</p>}
      <div role="grid" aria-label={t('Days of the month')} data-days-view className="calendar-view grid grid-cols-7 gap-1 sm:gap-1.5">
        {weekdays.map((w, i) => <div key={i} role="columnheader" className="pb-1 text-center text-xs font-medium text-subtle">{w}</div>)}
        {cells.map((day) => {
          const d = byDay.get(day)
          const inMonth = day.slice(0, 7) === month
          const level = d ? levelOf(d.done, d.planned) : -1
          const label = new Date(`${day}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
          const summary = !d || d.planned === 0
            ? t('{label}: not planned', { label })
            : focus
              ? t('{label}: {done} of {planned} done, {focus} focus', { label, done: d.done, planned: d.planned, focus: formatMinutes(d.focus_minutes) })
              : t('{label}: {done} of {planned} done', { label, done: d.done, planned: d.planned })
          return (
            <button key={day} type="button" role="gridcell" data-day={day} data-level={level} aria-label={summary} title={summary}
              disabled={!d?.document_id}
              onClick={() => d?.document_id && void navigate(`/documents/${d.document_id}`)}
              className={cn('relative flex aspect-square min-h-10 flex-col items-center justify-center rounded-control border text-sm tabular-nums transition-colors duration-(--motion-fast)',
                !inMonth && 'invisible',
                level < 0 ? 'border-border text-muted' : 'border-transparent',
                level === 3 && 'text-accent-contrast',
                d && !d.on && level < 0 && 'border-dashed text-subtle',
                day === today && 'ring-2 ring-accent ring-offset-1 ring-offset-card',
                d?.document_id ? 'press cursor-pointer hover:brightness-95' : 'cursor-default')}
              style={level >= 0 ? { background: LEVELS[level] } : undefined}>
              <span className="font-medium">{Number(day.slice(8))}</span>
              {d && d.planned > 0 && <span className="text-xs leading-none opacity-80 max-sm:hidden">{d.done}/{d.planned}</span>}
            </button>
          )
        })}
      </div>
      <p className="mt-3 text-xs text-muted">{t('Colour: how much of the day’s plan was done. Dashed: a day that is off.')}</p>
    </Section>
  )
}

/**
 * Each week of the month up to this one (the server lists no week that hasn't begun): days
 * planned, done vs. planned, focus time (unless `focus={false}`) and its summary.
 */
export function PlanWeeks({ month, focus = true }: { month: string; focus?: boolean }) {
  const weeks = useDayHistory(month).data?.weeks ?? []
  return (
    <Section title={t('Weeks')} icon={<FileText />}>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="pb-1.5 font-medium">{t('Week')}</th>
            <th className="pb-1.5 text-right font-medium">{t('Days planned')}</th>
            <th className="pb-1.5 text-right font-medium">{t('Done')}</th>
            {focus && <th className="pb-1.5 text-right font-medium max-sm:hidden">{t('Focused')}</th>}
            <th className="pb-1.5 text-right font-medium"><span className="sr-only">{t('Summary')}</span></th>
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.week} className="border-t border-border">
              <td className="py-1.5">{new Date(`${w.start}T12:00:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })}</td>
              <td className="py-1.5 text-right tabular-nums">{w.days_planned}</td>
              <td className="py-1.5 text-right tabular-nums">{w.planned ? `${w.done} / ${w.planned}` : '–'}</td>
              {focus && <td className="py-1.5 text-right tabular-nums max-sm:hidden">{formatMinutes(w.focus_minutes)}</td>}
              <td className="py-1.5 text-right">
                {w.review_document_id ? (
                  <Link to={`/documents/${w.review_document_id}`} className="font-medium text-accent hover:underline">{t('Summary')}</Link>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}
