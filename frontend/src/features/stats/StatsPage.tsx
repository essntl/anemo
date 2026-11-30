/**
 * Stats: focus, tasks, projects and (briefly) agents over a range of days. The server
 * does the counting, by day in the time zone of Settings → General; this page only
 * draws. Follows the project switcher.
 */
import { type ReactNode, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Bot, ChartColumn, Clock, FolderKanban, Grid3x3, SquareCheckBig, Target } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useScope } from '@/app/projectStore'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Input } from '@/components/ui/Input'
import { Segmented } from '@/components/ui/Segmented'
import { useToday } from '@/hooks/useNow'
import { plural, t } from '@/lib/i18n'
import { formatMinutes } from '@/features/focus/api'
import { dayOf } from '@/features/tasks/dates'
import { useStats } from './api'
import { BarChart } from './BarChart'
import { Heatmap } from './Heatmap'
import { HBars, Section, SplitBar, StatTile } from './parts'
import { type RangeKind, rangeFor, toBars } from './ranges'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { DaysView } from '@/features/dayplan/DaysView'

const count = (v: number) => String(Math.round(v))
const days = (n: number) => plural(n, '{n} day', '{n} days')

type View = 'overview' | 'days'

/** Stats has two views: the overview (focus, tasks, projects, agents) and Days, the day
 *  plans month by month (docs/specs/31-day-plan.md §7; /stats?view=days). */
export function StatsPage() {
  const [params, setParams] = useSearchParams()
  const view: View = params.get('view') === 'days' ? 'days' : 'overview'
  const viewSwitch = (
    <Segmented<View> label={t('View')} value={view} size="sm"
      onChange={(v) => setParams(v === 'days' ? { view: 'days' } : {}, { replace: true })}
      options={[{ value: 'overview', label: t('Overview') }, { value: 'days', label: t('Days') }]} />
  )
  if (view === 'days') {
    return (
      <PageBody>
        <PageHeader title={t('Stats')} chips={viewSwitch} />
        <p className="mb-4 max-w-2xl text-sm text-muted">{t('Your day plans: how much of each was done, your planning streak and each week’s summary.')}</p>
        <DaysView />
      </PageBody>
    )
  }
  return <Overview viewSwitch={viewSwitch} />
}

function Overview({ viewSwitch }: { viewSwitch: ReactNode }) {
  const today = dayOf(new Date(useToday()))
  const scope = useScope()
  const project = scope.kind === 'project' ? scope.project : null
  const [kind, setKind] = useState<RangeKind>('week')
  const [custom, setCustom] = useState(() => rangeFor('month', today))
  const range = kind === 'custom' ? custom : rangeFor(kind, today)
  const stats = useStats(range.from, range.to, project?.id, scope.kind === 'uncategorized')
  const s = stats.data

  const focusBars = useMemo(() => (s ? toBars(s.focus.by_day, today) : []), [s, today])
  const doneBars = useMemo(() => (s ? toBars(s.tasks.completed_by_day, today) : []), [s, today])
  const runBars = useMemo(() => (s ? toBars(s.agents.runs_by_day, today) : []), [s, today])
  const hours = useMemo(() => (s ? s.focus.by_hour.map((v, h) => ({ key: String(h), label: `${String(h).padStart(2, '0')}:00`, short: h % 3 === 0 ? String(h) : '', value: v })) : []), [s])

  const rangeSwitch = (
    <Segmented<RangeKind> label={t('Range')} value={kind} onChange={setKind} size="sm"
      options={[{ value: 'week', label: t('Week') }, { value: 'month', label: t('Month') }, { value: 'half', label: t('6 months') }, { value: 'custom', label: t('Custom') }]} />
  )
  return (
    <PageBody>
      {/* The range is a chip, after the project's. */}
      <PageHeader title={t('Stats')} chips={<>{viewSwitch}{rangeSwitch}</>} />
      <p className="mb-4 max-w-2xl text-sm text-muted">{project ? t('Your focus, tasks and projects over time in {project}.', { project: project.name }) : scope.kind === 'uncategorized' ? t('Your focus, tasks and projects over time, for what is in no project.') : t('Your focus, tasks and projects over time.')}</p>
      {kind === 'custom' && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">{t('From')}
            <Input type="date" className="w-auto" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} />
          </label>
          <label className="flex items-center gap-2">{t('to')}
            <Input type="date" className="w-auto" value={custom.to} min={custom.from} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} />
          </label>
        </div>
      )}
      {stats.isError && <p className="mb-3 text-sm text-error">{errorMessage(stats.error)}</p>}

      {s && s.focus.sessions === 0 && s.tasks.completed === 0 && s.focus.heatmap.every((d) => d.value === 0) ? (
        <Card>
          <EmptyState icon={<ChartColumn className="h-5 w-5" />} title={t('Nothing to count yet')}
            description={t('Finish a focus session or complete a task, and your progress, streaks and heatmap appear here.')}
            action={<Link to="/focus"><Button variant="primary">{t('Start focusing')}</Button></Link>} />
        </Card>
      ) : s && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t('Focused')} value={formatMinutes(s.focus.total_minutes)} sub={plural(s.focus.sessions, '{n} session', '{n} sessions')} />
            <StatTile label={t('Daily average')} value={formatMinutes(Math.round(s.focus.daily_average_minutes))} sub={plural(s.focus.by_day.length, 'over {n} day', 'over {n} days')} />
            <StatTile label={t('Streak')} value={days(s.focus.current_streak)} sub={plural(s.focus.longest_streak, 'longest {n} day', 'longest {n} days')} />
            <StatTile label={t('Tasks done')} value={count(s.tasks.completed)} sub={t('{added} added · {overdue} overdue now', { added: s.tasks.created, overdue: s.tasks.overdue_now })} />
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <Section title={focusBars.length < s.focus.by_day.length ? t('Focus per week') : t('Focus per day')} icon={<ChartColumn />}>
              <BarChart data={focusBars} height={200} />
            </Section>
            <Section title={t('Top tasks by focus')} icon={<Target />}>
              <HBars format={formatMinutes} empty={t('Link a task on the Focus page to see where your time goes.')}
                rows={s.tasks.top_by_focus.map((t) => ({ key: t.task_id, label: <Link to={`/tasks?task=${t.task_id}`} className="hover:underline">{t.title}</Link>, value: t.minutes }))} />
            </Section>
          </div>

          <Section title={t('Last 6 months')} icon={<Grid3x3 />}>
            <Heatmap days={s.focus.heatmap} today={today} />
          </Section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Section title={t('When you focus')} icon={<Clock />}>
              <BarChart data={hours} height={140} />
            </Section>
            <Section title={t('Sessions')} icon={<Target />}>
              <SplitBar a={s.focus.completed} b={s.focus.cut_short} labels={[t('Finished'), t('Cut short')]} />
              <p className="mt-3 text-sm text-muted">{t('A session is cut short when it is skipped or reset after at least a minute.')}</p>
            </Section>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Section title={t('Tasks completed')} icon={<SquareCheckBig />}>
              <BarChart data={doneBars} height={140} format={count} />
              <p className="mt-2 text-sm text-muted tabular-nums">{t('{added} added, {completed} completed in this range.', { added: s.tasks.created, completed: s.tasks.completed })}</p>
            </Section>
            <Section title={t('Projects')} icon={<FolderKanban />}>
              {s.projects.length === 0 ? <p className="text-sm text-muted">{t('No focus or completed tasks in this range.')}</p> : (
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wider text-muted">
                    <tr><th className="pb-1.5 font-semibold">{t('Project')}</th><th className="pb-1.5 text-right font-semibold">{t('Focus')}</th><th className="pb-1.5 text-right font-semibold">{t('Tasks done')}</th></tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {s.projects.map((p) => (
                      <tr key={p.project_id ?? 'none'}>
                        <td className="py-1.5"><span className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: p.color ?? 'var(--border-strong)' }} /><span className="truncate">{p.name}</span></span></td>
                        <td className="py-1.5 text-right tabular-nums">{formatMinutes(p.focus_minutes)}</td>
                        <td className="py-1.5 text-right tabular-nums">{p.tasks_completed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          </div>

          <Section title={t('Agent activity')} icon={<Bot />} action={<Link to="/settings/usage" className="text-sm font-medium text-accent hover:underline">{t('Usage and cost')}</Link>}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_280px]">
              <div>
                <p className="mb-2 text-sm text-muted tabular-nums">{plural(s.agents.runs, '{n} agent run', '{n} agent runs')}</p>
                <BarChart data={runBars} height={90} format={count} />
              </div>
              <div>
                <p className="mb-2 text-sm text-muted">{t('Document edits')}</p>
                <SplitBar a={s.agents.documents_by_you} b={s.agents.documents_by_agents} labels={[t('By you'), t('By agents')]} />
              </div>
            </div>
          </Section>
        </div>
      )}
    </PageBody>
  )
}
