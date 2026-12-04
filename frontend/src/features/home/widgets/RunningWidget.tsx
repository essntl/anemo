import { Link } from 'react-router'
import { Loader2, SquareTerminal } from 'lucide-react'
import { useCodeJobs } from '@/features/code/api'
import { jobTitle } from '@/features/code/jobTitle'
import { useNow } from '@/hooks/useNow'
import { formatAge } from '@/lib/format'
import { t } from '@/lib/i18n'
import { useEmptyNote } from '../emptyWidget'
import { jobProgress } from '../running'
import type { WidgetLayout } from '../layout'
import { ROWS } from './rows'
import { MoreLink, WidgetHeader } from './parts'

/**
 * A job's bar: how much of its to-do list is done, or, for a job without one, a band
 * that moves along (Claude Code says nothing else about how far it is). It stands still
 * when the system asks for less motion (app.css).
 */
function ProgressBar({ value, label }: { value: number | null; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value * 100)}
      className="relative h-1 overflow-hidden rounded-full bg-surface-2">
      {value === null ? (
        <span className="progress-sweep absolute inset-y-0 left-0 w-2/5 rounded-full bg-accent" />
      ) : (
        <span className="absolute inset-y-0 left-0 rounded-full bg-accent transition-[width]" style={{ width: `${Math.max(value * 100, 4)}%` }} />
      )}
    </div>
  )
}

/** Running: the Claude Code jobs at work now, each with its short title, how long it has run, and its progress. */
export function RunningWidget({ item }: { item: WidgetLayout }) {
  const jobs = useCodeJobs({ project: null, state: 'running' })
  const running = jobs.data?.pages.flatMap((page) => page.jobs) ?? []
  // How long each has run moves on once a minute.
  const now = new Date(useNow())
  const empty = jobs.isSuccess && running.length === 0
  // A phone folds it to one line while nothing runs.
  useEmptyNote(empty ? t('Nothing running.') : null)
  const rows = ROWS[item.h] + (item.w > 1 ? 1 : 0)
  const shown = running.slice(0, rows)
  return (
    <>
      <WidgetHeader title={t('Running')} icon={<SquareTerminal />}>
        <Link to="/code" className="relative touch-target flex h-8 items-center px-1 text-sm font-medium text-accent hover:underline max-md:text-xs pointer-coarse:h-11">{t('Code')}</Link>
      </WidgetHeader>
      <div className="flex-1 px-2 pb-3 max-md:pb-2">
        {empty && <p className="px-2 py-2 text-sm text-muted">{t('Nothing running.')}</p>}
        <ul className="max-md:divide-y max-md:divide-border/35">
          {shown.map((job) => {
            const title = jobTitle(job) || t('(no title)')
            return (
              <li key={job.id}>
                <Link to={`/code/${job.id}`} className="flex flex-col gap-1.5 rounded-control px-2 py-2 press-row max-md:rounded-none">
                  <span className="flex items-center gap-2.5">
                    <Loader2 aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin text-accent motion-reduce:animate-none" />
                    <span className="min-w-0 flex-1 truncate text-base max-md:text-sm max-md:font-medium">{title}</span>
                    <span className="shrink-0 text-sm tabular-nums text-muted max-md:text-xs max-md:text-subtle" title={t('Running for')}>{formatAge(job.started_at, now)}</span>
                  </span>
                  <ProgressBar value={jobProgress(job)} label={t('Progress of “{title}”', { title })} />
                </Link>
              </li>
            )
          })}
        </ul>
        <MoreLink to="/code" count={running.length - shown.length} />
      </div>
    </>
  )
}
