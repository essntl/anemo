/**
 * Profile (spec 33 §5.3b): who you are and how your days go, on one page. It replaces Stats
 * (its overview and its Days view) and Settings → Profile.
 *
 * - The header: your avatar and name, edited where they are (ProfileHeader), the chips (the
 *   project, the range) and six tiles: focus, the daily average, tasks done, and the day
 *   plans of the range. The name is the page's heading; the top bar has no title of its own.
 * - Focus per day and the top tasks; the month of day plans beside when you focus and how
 *   sessions end; the last six months; each week of the month's plans.
 *
 * The range and the month are in the address (?range=…, ?month=…), so going back restores
 * them, and the page's scroll is remembered too. A new range or project fades the numbers
 * over (the old ones stay until the new ones are there: no jump). With Focus switched off
 * (Settings → Pages), every focus part is left out (tiles, charts, the heatmap, the weeks'
 * and the days' focus time, "Start focusing") and the rest closes up: four tiles in two
 * columns, the day plans beside the weeks. The server does the counting, by local day in the
 * time zone of Settings → General.
 */
import { type ReactNode, useEffect, useMemo } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { ChartColumn, Clock, Grid3x3, Target } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useScope } from '@/app/projectStore'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/EmptyState'
import { Input } from '@/components/ui/Input'
import { PageBody } from '@/components/ui/PageBody'
import { PageChips } from '@/components/ui/PageHeader'
import { Segmented } from '@/components/ui/Segmented'
import { useToday } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'
import { usePageScrollMemory } from '@/lib/scrollMemory'
import { DayPlanMonth, monthKey, PlanWeeks } from '@/features/dayplan/DayPlanMonth'
import { formatMinutes } from '@/features/focus/api'
import { useOffPages } from '@/features/settings/navigation'
import { useStats } from '@/features/stats/api'
import { BarChart } from '@/features/stats/BarChart'
import { Heatmap } from '@/features/stats/Heatmap'
import { HBars, Section, SplitBar, StatTile } from '@/features/stats/parts'
import { type RangeKind, rangeFor, toBars } from '@/features/stats/ranges'
import { dayOf } from '@/features/tasks/dates'
import { ProfileHeader } from './ProfileHeader'

const KINDS: RangeKind[] = ['week', 'month', 'half', 'custom']
const days = (n: number) => plural(n, '{n} day', '{n} days')
const DATE = /^\d{4}-\d{2}-\d{2}$/

export function ProfilePage() {
  const today = dayOf(new Date(useToday()))
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const scope = useScope()
  const project = scope.kind === 'project' ? scope.project : null
  const focusOn = !useOffPages().includes('focus')
  const scroller = usePageScrollMemory<HTMLDivElement>('page:profile')

  const kind = (KINDS as string[]).includes(params.get('range') ?? '') ? (params.get('range') as RangeKind) : 'week'
  const fallback = rangeFor('month', today)
  const custom = {
    from: DATE.test(params.get('from') ?? '') ? params.get('from')! : fallback.from,
    to: DATE.test(params.get('to') ?? '') ? params.get('to')! : fallback.to,
  }
  const range = kind === 'custom' ? custom : rangeFor(kind, today)
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : monthKey(new Date(`${today}T12:00:00`))
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) if (v === null) next.delete(k); else next.set(k, v)
    setParams(next, { replace: true })
  }

  const stats = useStats(range.from, range.to, project?.id, scope.kind === 'uncategorized')
  const s = stats.data
  const focusBars = useMemo(() => (s ? toBars(s.focus.by_day, today) : []), [s, today])
  const hours = useMemo(() => (s ? s.focus.by_hour.map((v, h) => ({ key: String(h), label: `${String(h).padStart(2, '0')}:00`, short: h % 3 === 0 ? String(h) : '', value: v })) : []), [s])

  // The tab's title: the page has no title in the top bar (the name is its heading).
  useEffect(() => {
    const before = document.title
    document.title = `${t('Profile')} · Anemo`
    return () => { document.title = before }
  }, [])

  // /stats?view=days (and the Day plan widget) come here to the day plans.
  useEffect(() => {
    if (location.hash === '#day-plans') document.getElementById('day-plans')?.scrollIntoView({ block: 'start' })
  }, [location.hash, s !== undefined])

  const rangeSwitch = (
    <Segmented<RangeKind> label={t('Range')} value={kind} size="sm" onChange={(v) => set({ range: v === 'week' ? null : v })}
      options={[{ value: 'week', label: t('Week') }, { value: 'month', label: t('Month') }, { value: 'half', label: t('6 months') }, { value: 'custom', label: t('Custom') }]} />
  )
  const empty = s && s.focus.sessions === 0 && s.tasks.completed === 0 && s.plans.days_planned === 0 && s.focus.heatmap.every((d) => d.value === 0)
  const plansNote = project || scope.kind === 'uncategorized' ? t('Day plans belong to no project: these are all of them.') : undefined
  const p = s?.plans

  const tiles = s && p && !empty ? (
    // Six tiles in three columns (two on a phone); four, without Focus, in two at every width.
    <div data-profile-tiles className={cn('grid grid-cols-2 gap-3 transition-opacity duration-(--motion-base)', focusOn && 'sm:grid-cols-3', stats.isPlaceholderData && 'opacity-60')}>
      {focusOn && <StatTile label={t('Focused')} value={formatMinutes(s.focus.total_minutes)}
        sub={`${plural(s.focus.sessions, '{n} session', '{n} sessions')} · ${t('streak {days}', { days: days(s.focus.current_streak) })}`} />}
      {focusOn && <StatTile label={t('Daily average')} value={formatMinutes(Math.round(s.focus.daily_average_minutes))} sub={plural(s.focus.by_day.length, 'over {n} day', 'over {n} days')} />}
      <StatTile label={t('Tasks done')} value={String(s.tasks.completed)} sub={t('{added} added · {overdue} overdue now', { added: s.tasks.created, overdue: s.tasks.overdue_now })} />
      <StatTile label={t('Planning streak')} value={days(p.current_streak)} sub={plural(p.longest_streak, 'longest {n} day', 'longest {n} days')} />
      <StatTile label={t('Days planned')} value={String(p.days_planned)} sub={plural(s.focus.by_day.length, 'of {n} day', 'of {n} days')} />
      {/* A short label: "Done vs. planned" wrapped in a narrow tile. */}
      <StatTile label={t('Plan done')} value={`${p.done} / ${p.planned}`} sub={p.planned ? t('{percent}% done', { percent: Math.round((p.done / p.planned) * 100) }) : t('nothing planned')} />
    </div>
  ) : undefined

  return (
    <PageBody width="wide">
      <div ref={scroller}>
        {/* The project chip is the page's first chip (PageChips, at the right of the name). */}
        <ProfileHeader chips={<ScopeChips>{rangeSwitch}</ScopeChips>} tiles={tiles} />
        {kind === 'custom' && (
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2">{t('From')}
              <Input type="date" className="w-auto" value={custom.from} max={custom.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
            </label>
            <label className="flex items-center gap-2">{t('to')}
              <Input type="date" className="w-auto" value={custom.to} min={custom.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
            </label>
          </div>
        )}
        {stats.isError && <p className="mb-3 text-sm text-error">{errorMessage(stats.error)}</p>}

        {empty ? (
          <Card>
            <EmptyState icon={<ChartColumn className="h-5 w-5" />} title={t('Nothing to count yet')}
              description={focusOn
                ? t('Finish a focus session, complete a task or plan a day, and your progress, streaks and heatmap appear here.')
                : t('Complete a task or plan a day, and your progress and streaks appear here.')}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {focusOn && <Link to="/focus"><Button variant="primary">{t('Start focusing')}</Button></Link>}
                  <Link to="/home?plan=form"><Button variant={focusOn ? undefined : 'primary'}>{t('Plan your day')}</Button></Link>
                </div>
              } />
          </Card>
        ) : s && p && (
          // The old numbers stay, a little faded, until the new range's are there.
          <div data-profile-stats className={cn('flex flex-col gap-4 transition-opacity duration-(--motion-base)', stats.isPlaceholderData && 'opacity-60')}>
            {focusOn ? (
              <>
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_420px]">
                  <Section title={focusBars.length < s.focus.by_day.length ? t('Focus per week') : t('Focus per day')} icon={<ChartColumn />}>
                    <BarChart data={focusBars} height={200} />
                  </Section>
                  <Section title={t('Top tasks by focus')} icon={<Target />}>
                    <HBars format={formatMinutes} empty={t('Link a task on the Focus page to see where your time goes.')}
                      rows={s.tasks.top_by_focus.map((x) => ({ key: x.task_id, label: <Link to={`/tasks?task=${x.task_id}`} className="hover:underline">{x.title}</Link>, value: x.minutes }))} />
                  </Section>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div id="day-plans" className="scroll-mt-4">
                    <DayPlanMonth month={month} onMonth={(m) => set({ month: m })} note={plansNote} />
                  </div>
                  <div className="flex flex-col gap-4">
                    <Section title={t('When you focus')} icon={<Clock />}>
                      <BarChart data={hours} height={140} />
                    </Section>
                    <Section title={t('Sessions')} icon={<Target />}>
                      <SplitBar a={s.focus.completed} b={s.focus.cut_short} labels={[t('Finished'), t('Cut short')]} />
                      <p className="mt-3 text-sm text-muted">{t('A session is cut short when it is skipped or reset after at least a minute.')}</p>
                    </Section>
                  </div>
                </div>

                <Section title={t('Last 6 months')} icon={<Grid3x3 />}>
                  <Heatmap days={s.focus.heatmap} today={today} />
                </Section>

                <PlanWeeks month={month} />
              </>
            ) : (
              // Without Focus: the month of day plans beside its weeks (one column on a phone).
              <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                <div id="day-plans" className="scroll-mt-4">
                  <DayPlanMonth month={month} onMonth={(m) => set({ month: m })} note={plansNote} focus={false} />
                </div>
                <PlanWeeks month={month} focus={false} />
              </div>
            )}
          </div>
        )}
      </div>
    </PageBody>
  )
}

/** The project chip (on the pages that filter by project) and then the page's own chips. */
function ScopeChips({ children }: { children: ReactNode }) {
  return <PageChips className="flex flex-wrap items-center gap-2">{children}</PageChips>
}
