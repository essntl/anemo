/**
 * Home's day plan widget (docs/specs/31-day-plan.md §6): before planning, "Plan today"
 * (and a line when yesterday left plan tasks open); while a run works on the day,
 * "Planning…"; after, a timeline of today's timed tasks (the one going on highlighted, a
 * line where "now" is) and the untimed to-do list. Tasks are ticked off here; each timed
 * task can start the focus timer. Re-plan, the day document and (after the evening log)
 * a note are one tap away. The boxes themselves are DayPlanBoxes, on Home.
 */
import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { CalendarCheck, Check, FileText, Loader2, NotebookPen, Play, RefreshCw, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useNow } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { formatUpcoming } from '@/lib/format'
import { plural, t } from '@/lib/i18n'
import { useFocusOnTask } from '@/features/focus/focusOnTask'
import { type Task, useTasks } from '@/features/tasks/api'
import { useToggleDone } from '@/features/tasks/useToggleDone'
import { TaskLine, WidgetHeader } from '@/features/home/widgets/parts'
import { ROWS } from '@/features/home/widgets/rows'
import type { WidgetLayout } from '@/features/home/layout'
import { type DayPlan, dayPlanKey, type PlanItem, useDayPlan } from './api'
import { openPlanBox } from './dayPlanStore'
import { endOf, hhmmOf, minutesNow, minutesOf, nowLineAt, timed } from './timeline'

export function DayPlanWidget({ item, phone }: { item: WidgetLayout; phone?: boolean }) {
  const plan = useDayPlan()
  const data = plan.data
  return (
    <>
      <WidgetHeader title={t('Day plan')} icon={<CalendarCheck />} to="/profile#day-plans">
        {data?.state === 'planned' && <PlanMenu plan={data} />}
      </WidgetHeader>
      <div data-day-plan={data?.state ?? 'loading'} className="flex min-h-0 flex-1 flex-col px-2 pb-3">
        {!data ? null : data.state === 'planned' ? (
          <Planned plan={data} rows={ROWS[item.h] + (item.h === 1 ? 0 : 2)} phone={!!phone} />
        ) : data.state === 'planning' ? (
          <Working text={t('Planning…')} />
        ) : (
          <NotPlanned plan={data} />
        )}
        {data && <NextPrompt plan={data} />}
      </div>
    </>
  )
}

/** "Next prompt: Tomorrow 07:30 · Change": when "Plan your day" comes next, one-off changes
 *  included. Hidden while the feature is off. */
function NextPrompt({ plan }: { plan: DayPlan }) {
  if (!plan.enabled) return null
  return (
    <p className="mt-auto flex min-w-0 items-center gap-1 px-2 pt-2 text-xs text-muted">
      <span className="min-w-0 truncate">
        {plan.next_prompt ? t('Next prompt: {when}', { when: formatUpcoming(plan.next_prompt) }) : t('No prompt coming up')}
      </span>
      <span aria-hidden>·</span>
      <button type="button" className="relative touch-target shrink-0 font-medium text-accent hover:underline" onClick={() => openPlanBox('change')}>
        {t('Change')}
      </button>
    </p>
  )
}

function Working({ text }: { text: string }) {
  return (
    <div role="status" className="swap-in flex flex-1 flex-col items-center justify-center gap-2 py-4 text-sm text-muted">
      <Loader2 className="h-5 w-5 animate-spin text-accent" aria-hidden />
      <span className="shimmer font-medium">{text}</span>
    </div>
  )
}

function NotPlanned({ plan }: { plan: DayPlan }) {
  return (
    <div className="swap-in flex flex-1 flex-col items-center justify-center gap-2 px-2 py-3 text-center">
      {plan.state === 'failed' && (
        <p className="text-sm text-error">{plan.error ? t('Planning failed: {error}', { error: plan.error }) : t('Planning failed.')}</p>
      )}
      {!plan.enabled && (
        <p className="text-sm text-muted">
          {t('Day plan is off.')}{' '}
          <Link to="/settings/dayplan" className="font-medium text-accent hover:underline">{t('Set it up')}</Link>
        </p>
      )}
      {plan.leftovers > 0 && (
        <p className="text-sm text-muted">
          {plural(plan.leftovers, '{n} task left from yesterday', '{n} tasks left from yesterday')}
        </p>
      )}
      <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => openPlanBox('form')}>
        {plan.state === 'failed' ? t('Try again') : t('Plan today')}
      </Button>
    </div>
  )
}

function PlanMenu({ plan }: { plan: DayPlan }) {
  const button = 'press relative touch-target flex h-8 w-8 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text pointer-coarse:h-10 pointer-coarse:w-10'
  return (
    <div className="flex items-center">
      <button type="button" className={button} aria-label={t('Re-plan')} title={t('Re-plan')} disabled={!!plan.busy}
        onClick={() => openPlanBox('replan')}>
        <RefreshCw className={cn('h-4 w-4', plan.busy && 'animate-spin')} />
      </button>
      {plan.document_id && (
        <Link to={`/documents/${plan.document_id}`} className={button} aria-label={t('Open the day document')} title={t('Open the day document')}>
          <FileText className="h-4 w-4" />
        </Link>
      )}
    </div>
  )
}

function Planned({ plan, rows, phone }: { plan: DayPlan; rows: number; phone: boolean }) {
  const tasks = useTasks()
  // A task ticked off (here, or anywhere else): the plan's own copy follows.
  const qc = useQueryClient()
  const changed = tasks.dataUpdatedAt
  const seen = useRef(changed)
  useEffect(() => {
    if (seen.current === changed) return
    seen.current = changed
    void qc.invalidateQueries({ queryKey: dayPlanKey })
  }, [changed, qc])
  const byId = new Map((tasks.data ?? []).map((task) => [task.id, task]))
  const minutes = minutesNow(new Date(useNow()))
  const list = timed(plan.items)
  const todo = plan.items.filter((i) => !i.start)
  const line = nowLineAt(plan.items, minutes)
  const done = plan.items.filter((i) => i.done).length
  // On a phone the widget is as long as the plan; elsewhere it shows what its height holds.
  const room = phone ? Infinity : rows
  const shownTimed = list.slice(0, room)
  const shownTodo = todo.slice(0, Math.max(0, room - shownTimed.length))
  const rest = list.length + todo.length - shownTimed.length - shownTodo.length
  return (
    <div className="swap-in flex min-h-0 flex-1 flex-col">
      {plan.busy && <p role="status" className="px-2 pb-1 text-xs font-medium text-accent shimmer">{plan.busy === 'log' ? t('Writing the log…') : t('Re-planning…')}</p>}
      <p className="px-2 pb-1 text-xs text-muted tabular-nums">{t('{done} of {total} done', { done, total: plan.items.length })}</p>
      {shownTimed.length > 0 && (
        <ol aria-label={t('Timeline')} className="relative flex flex-col">
          {shownTimed.map((i, at) => (
            <TimelineRow key={i.task_id} item={i} task={byId.get(i.task_id)} minutes={minutes} lineBefore={line === at} />
          ))}
          {line === shownTimed.length && line === list.length && <NowLine minutes={minutes} />}
        </ol>
      )}
      {shownTodo.length > 0 && (
        <>
          {shownTimed.length > 0 && <h3 className="px-2 pb-0.5 pt-2 text-xs font-semibold uppercase tracking-wider text-subtle">{t('To do')}</h3>}
          <ul aria-label={t('To do')} className="flex flex-col">
            {shownTodo.map((i) => {
              const task = byId.get(i.task_id)
              return task ? <TaskLine key={i.task_id} task={task} showDue={false} /> : <PlainLine key={i.task_id} item={i} />
            })}
          </ul>
        </>
      )}
      {rest > 0 && <p className="px-2 pt-1 text-sm text-muted">{t('+{count} more', { count: rest })}</p>}
      {plan.log_at && !plan.note_at && (
        <Button size="sm" variant="ghost" className="mt-1 self-start" icon={<NotebookPen className="h-3.5 w-3.5" />} onClick={() => openPlanBox('note')}>
          {t('Add a note about today')}
        </Button>
      )}
    </div>
  )
}

function NowLine({ minutes }: { minutes: number }) {
  return (
    <li aria-label={t('Now, {time}', { time: hhmmOf(minutes) })} className="flex items-center gap-2 px-2 py-0.5">
      <span className="w-11 shrink-0 text-right text-xs font-semibold tabular-nums text-accent">{hhmmOf(minutes)}</span>
      <span className="h-px flex-1 bg-accent" />
    </li>
  )
}

function PlainLine({ item }: { item: PlanItem }) {
  return <li className={cn('truncate px-2 py-1.5 text-base', item.done && 'text-muted line-through')}>{item.title}</li>
}

/** A timed task: its time, a check box, its title, and "Start focus". The one going on is
 *  highlighted, with a bar for how far it is. */
function TimelineRow({ item, task, minutes, lineBefore }: { item: PlanItem; task?: Task; minutes: number; lineBefore: boolean }) {
  const { toggle } = useToggleDone()
  const focusOn = useFocusOnTask()
  const start = minutesOf(item.start!), end = endOf(item)
  const current = !item.done && start <= minutes && minutes < end
  const past = !current && end <= minutes
  const progress = current ? (minutes - start) / Math.max(1, end - start) : 0
  return (
    <>
      {lineBefore && <NowLine minutes={minutes} />}
      <li data-current={current || undefined}
        className={cn('relative flex items-center gap-2 rounded-control px-2 py-1.5 transition-colors duration-(--motion-base)',
          current && 'bg-accent-soft')}>
        <span className={cn('w-11 shrink-0 text-right text-xs tabular-nums', current ? 'font-semibold text-accent' : 'text-muted')}>{item.start}</span>
        <button type="button" role="checkbox" aria-checked={item.done} disabled={!task}
          aria-label={item.done ? t('Reopen “{title}”', { title: item.title }) : t('Complete “{title}”', { title: item.title })}
          onClick={() => task && void toggle(task)}
          className={cn('relative touch-target flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 transition-colors pointer-coarse:h-6 pointer-coarse:w-6',
            item.done ? 'check-in border-success bg-success text-white' : 'border-border-strong hover:border-accent')}>
          {item.done && <Check className="h-3 w-3" strokeWidth={3} />}
        </button>
        <span className="min-w-0 flex-1">
          <Link to={`/tasks?task=${item.task_id}`}
            className={cn('block truncate text-base hover:text-accent', item.done && 'text-muted line-through', past && !item.done && 'text-muted')}>
            {item.title}
          </Link>
          {current && (
            <span className="mt-1 block h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden>
              <span className="block h-full rounded-full bg-accent transition-[width] duration-(--motion-slow)" style={{ width: `${Math.round(progress * 100)}%` }} />
            </span>
          )}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-subtle max-sm:hidden">{item.end ?? ''}</span>
        {!item.done && (
          <button type="button" aria-label={t('Start focus on “{title}”', { title: item.title })} title={t('Start focus')}
            onClick={() => focusOn({ id: item.task_id, title: item.title })}
            className="press relative touch-target flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-accent pointer-coarse:h-9 pointer-coarse:w-9">
            <Play className="h-3.5 w-3.5" />
          </button>
        )}
      </li>
    </>
  )
}
