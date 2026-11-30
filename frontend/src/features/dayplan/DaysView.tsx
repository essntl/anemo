/**
 * Stats → Days (docs/specs/31-day-plan.md §7): a month of day plans. Each planned day is
 * coloured by how much of its plan was done; days without a plan stay empty. Above it the
 * planning streaks (only days that are switched on count, so a day off never breaks one);
 * below, each week's planned vs. done and focus time, with its summary. A day opens its day
 * document. Every number comes from the server (the plans, tasks and focus sessions).
 */
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { CalendarCheck, ChevronLeft, ChevronRight, FileText } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { useToday } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { dateLocale, plural, t } from '@/lib/i18n'
import { monthGrid } from '@/features/calendar/monthGrid'
import { formatMinutes } from '@/features/focus/api'
import { Section, StatTile } from '@/features/stats/parts'
import { dayOf } from '@/features/tasks/dates'
import { useDayHistory } from './api'
import { levelOf } from './timeline'

/** The colour of a planned day (levelOf): more done, more accent. */
const LEVELS = [
  'color-mix(in oklab, var(--accent) 14%, var(--card))',
  'color-mix(in oklab, var(--accent) 35%, var(--card))',
  'color-mix(in oklab, var(--accent) 60%, var(--card))',
  'var(--accent)',
]

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

export function DaysView() {
  const today = dayOf(new Date(useToday()))
  const [shown, setShown] = useState(() => new Date(`${today}T12:00:00`))
  const month = monthKey(shown)
  const history = useDayHistory(month)
  const navigate = useNavigate()
  const h = history.data
  const byDay = new Map((h?.days ?? []).map((d) => [d.day, d]))
  const cells = monthGrid(shown.getFullYear(), shown.getMonth())
  const weekdays = cells.slice(0, 7).map((d) => new Date(`${d}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'narrow' }))
  const move = (by: number) => setShown(new Date(shown.getFullYear(), shown.getMonth() + by, 15))
  const planned = (h?.days ?? []).filter((d) => d.planned > 0)
  const done = planned.reduce((n, d) => n + d.done, 0)
  const total = planned.reduce((n, d) => n + d.planned, 0)
  const days = (n: number) => plural(n, '{n} day', '{n} days')
  return (
    <div className="flex flex-col gap-4" data-days-view>
      {history.isError && <p className="text-sm text-error">{errorMessage(history.error)}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('Planning streak')} value={days(h?.current_streak ?? 0)} sub={plural(h?.longest_streak ?? 0, 'longest {n} day', 'longest {n} days')} />
        <StatTile label={t('Days planned')} value={String(planned.length)} sub={t('this month')} />
        <StatTile label={t('Done vs. planned')} value={`${done} / ${total}`} sub={total ? t('{percent}% done', { percent: Math.round((done / total) * 100) }) : t('nothing planned')} />
        <StatTile label={t('Focused')} value={formatMinutes((h?.days ?? []).reduce((n, d) => n + d.focus_minutes, 0))} sub={t('this month')} />
      </div>

      <Section title={shown.toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' })} icon={<CalendarCheck />}
        action={
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" aria-label={t('Previous month')} onClick={() => move(-1)}><ChevronLeft className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" aria-label={t('Next month')} disabled={month >= today.slice(0, 7)} onClick={() => move(1)}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        }>
        <div role="grid" aria-label={t('Days of the month')} className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {weekdays.map((w, i) => <div key={i} role="columnheader" className="pb-1 text-center text-xs font-medium text-subtle">{w}</div>)}
          {cells.map((day) => {
            const d = byDay.get(day)
            const inMonth = day.slice(0, 7) === month
            const level = d ? levelOf(d.done, d.planned) : -1
            const label = new Date(`${day}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' })
            const summary = d && d.planned > 0
              ? t('{label}: {done} of {planned} done, {focus} focus', { label, done: d.done, planned: d.planned, focus: formatMinutes(d.focus_minutes) })
              : t('{label}: not planned', { label })
            return (
              <button key={day} type="button" role="gridcell" data-day={day} data-level={level} aria-label={summary} title={summary}
                disabled={!d?.document_id}
                onClick={() => d?.document_id && void navigate(`/documents/${d.document_id}`)}
                className={cn('relative flex aspect-square min-h-9 flex-col items-center justify-center rounded-control border text-sm tabular-nums transition-colors duration-(--motion-fast)',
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

      <Section title={t('Weeks')} icon={<FileText />}>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="pb-1.5 font-medium">{t('Week')}</th>
              <th className="pb-1.5 text-right font-medium">{t('Days planned')}</th>
              <th className="pb-1.5 text-right font-medium">{t('Done')}</th>
              <th className="pb-1.5 text-right font-medium max-sm:hidden">{t('Focused')}</th>
              <th className="pb-1.5 text-right font-medium"><span className="sr-only">{t('Summary')}</span></th>
            </tr>
          </thead>
          <tbody>
            {(h?.weeks ?? []).map((w) => (
              <tr key={w.week} className="border-t border-border">
                <td className="py-1.5">{new Date(`${w.start}T12:00:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })}</td>
                <td className="py-1.5 text-right tabular-nums">{w.days_planned}</td>
                <td className="py-1.5 text-right tabular-nums">{w.planned ? `${w.done} / ${w.planned}` : '–'}</td>
                <td className="py-1.5 text-right tabular-nums max-sm:hidden">{formatMinutes(w.focus_minutes)}</td>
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
    </div>
  )
}
