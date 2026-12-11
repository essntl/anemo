/**
 * The list of the Code page (docs/specs/code-sessions.md §7.2): one row per thread,
 * showing its latest job, grouped by project; filters by project and state, kept in
 * the address. Refreshed by the app-wide `code.job` notice (features/chat/useAppEvents.ts).
 */
import { useCallback, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Clock, FolderGit2, GitBranch, GitPullRequest, Plus, SquareTerminal, TriangleAlert, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import type { MenuAction } from '@/components/ui/ActionMenu'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { chooseDialog } from '@/components/ui/dialogs'
import { Elapsed } from '@/components/ui/Elapsed'
import { EmptyState } from '@/components/ui/EmptyState'
import { Lingering } from '@/components/ui/Lingering'
import { PageHeader } from '@/components/ui/PageHeader'
import { useFullWidthAction } from '@/features/appearance/useFullWidth'
import { Select } from '@/components/ui/Select'
import { cn } from '@/lib/cn'
import { formatCost, formatDuration, formatWhen } from '@/lib/format'
import { msg, plural, t } from '@/lib/i18n'
import { withoutAgent } from './agents'
import { type CodeEngine, type CodeFilters, useCodeJobs, usePrefetchCodeJob } from './api'
import { jobTitle } from './jobTitle'
import { NewJobDialog } from './NewJobDialog'
import { CodeUsageBar } from './UsageMeter'
import { StateBadge } from './parts'
import { useCodeQueue } from './queueStore'
import { type CodeJobState, type CodeThread, JOB_STATES, groupByProject, jobDurationMs, pullRequest, toThreads } from './threads'
import { ENGINE_LABELS, hitRate, lowHitRate, optionsLine, shortModel } from './codeCommands'
import { percent } from './usage'
import { repoInScope } from './projectScope'
import { useScope } from '@/app/projectStore'
import { useProjects } from '@/features/tasks/api'

const STATE_FILTER: Record<CodeJobState, string> = {
  running: msg('Running'),
  done: msg('Done'),
  failed: msg('Failed'),
  cancelled: msg('Cancelled'),
  exited_without_result: msg('Exited without result'),
}

/** The filters as the address has them (`?project=…&state=…`). */
function filtersOf(params: URLSearchParams): CodeFilters {
  const state = params.get('state')
  return {
    project: params.get('project') || null,
    state: JOB_STATES.includes(state as CodeJobState) ? (state as CodeJobState) : null,
  }
}

function ThreadRow({ thread, selected, search }: { thread: CodeThread; selected: boolean; search: string }) {
  const job = thread.latest
  const running = job.state === 'running'
  const ms = jobDurationMs(job)
  const pr = pullRequest(job.pr_url ?? thread.jobs.map((j) => j.pr_url).filter(Boolean).at(-1))
  const branch = job.branch
  const followUps = thread.jobs.length - 1
  const queued = useCodeQueue((s) => s.byThread[thread.id])
  const prefetch = usePrefetchCodeJob()
  const hits = hitRate(thread.tokens)
  const lowHits = lowHitRate(hits, thread.tokens)
  const model = [shortModel(job.model), optionsLine(job)].filter(Boolean).join(' · ')
  return (
    <li>
      <Link to={`/code/${job.id}${search}`} aria-current={selected ? 'page' : undefined} data-testid="code-thread"
        onPointerEnter={() => prefetch(job.id)} onFocus={() => prefetch(job.id)}
        className={cn('block rounded-lg px-3 py-2 press-row', selected && 'bg-accent-soft hover:bg-accent-soft')}>
        <div className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 break-words text-base font-medium leading-snug [overflow-wrap:anywhere] line-clamp-2">{jobTitle(thread.first) || t('(no title)')}</span>
          {job.engine === 'antigravity' && <Badge tone="neutral" className="shrink-0">Antigravity</Badge>}
          {job.engine === 'opencode' && <Badge tone="neutral" className="shrink-0">OpenCode</Badge>}
          <StateBadge state={job.state} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted tabular-nums">
          <span className="min-w-0 truncate">
            {job.device.name}
            {!job.device.online && <span className="text-warning"> · {t('offline')}</span>}
          </span>
          <span>{t('started {when}', { when: formatWhen(job.started_at) })}</span>
          {running ? <Elapsed since={job.started_at} /> : ms !== null && <span>{formatDuration(ms / 1000)}</span>}
          {thread.turns !== null && <span>{plural(thread.turns, '{n} turn', '{n} turns')}</span>}
          {thread.costUsd !== null && (job.engine === 'opencode' ? thread.costUsd > 0 : true) && (
            job.engine === 'opencode' ? (
              <span>{formatCost(thread.costUsd)}</span>
            ) : (
              <span title={t('API-equivalent cost: what these tokens would cost on the API, not money spent')}>
                {t('{cost} API-equivalent', { cost: formatCost(thread.costUsd) })}
              </span>
            )
          )}
          {hits !== null && (
            <span data-testid="thread-cache-hits" className={cn(lowHits && 'font-medium text-warning')}
              title={lowHits ? t('Few cache hits: open the job for why') : t('Read from the prompt cache')}>
              {t('{rate} cached', { rate: percent(hits) })}
            </span>
          )}
          {model && <span className="min-w-0 truncate">{model}</span>}
        </div>
        {(branch || pr || followUps > 0 || queued) && (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
            {branch && (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-muted">
                <GitBranch aria-hidden="true" className="h-3 w-3 shrink-0" /><span className="truncate font-mono">{branch}</span>
              </span>
            )}
            {pr && (
              <span className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-muted">
                <GitPullRequest aria-hidden="true" className="h-3 w-3 shrink-0" />#{pr.number}
              </span>
            )}
            {queued && (
              <span data-testid="thread-queued" className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5', queued.held ? 'bg-warning/12 text-warning' : 'bg-surface-2 text-muted')}>
                {queued.held ? <TriangleAlert aria-hidden="true" className="h-3 w-3 shrink-0" /> : <Clock aria-hidden="true" className="h-3 w-3 shrink-0" />}
                {queued.held ? t('Message not sent') : t('Message queued')}
              </span>
            )}
            {followUps > 0 && <span className="text-subtle">{plural(followUps, '{n} follow-up', '{n} follow-ups')}</span>}
          </div>
        )}
      </Link>
    </li>
  )
}

function Skeleton() {
  return (
    <div aria-busy="true" aria-label={t('Loading…')} className="space-y-2 px-3 py-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="space-y-1.5 rounded-lg py-1">
          <div className="h-3.5 w-3/4 animate-pulse rounded bg-surface-2" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-surface-2" />
        </div>
      ))}
    </div>
  )
}

function EngineSwitch({ value, onChange }: { value: CodeEngine; onChange: (v: CodeEngine) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label={t('Coding engine')}
      data-testid="code-engine-switch"
      className="code-engines mt-3 grid grid-cols-3 rounded-xl bg-surface-2 p-1 text-xs font-medium"
    >
      {(['claude', 'antigravity', 'opencode'] as const).map((eng) => {
        const active = value === eng
        return (
          <button
            key={eng}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => { if (!active) onChange(eng) }}
            className={cn(
              'truncate rounded-lg px-1.5 py-2 text-center transition-colors',
              active ? 'bg-surface text-text shadow-soft' : 'text-muted hover:text-text',
            )}
          >
            {ENGINE_LABELS[eng]}
          </button>
        )
      })}
    </div>
  )
}

/** The list. `jobId` is the open job (its thread is marked). */
export function CodeJobList({
  jobId,
  engine = 'claude',
  onEngine,
  onSetup,
}: {
  jobId?: string
  engine?: CodeEngine
  onEngine?: (engine: CodeEngine) => void
  onSetup?: () => void
}) {
  const [starting, setStarting] = useState(false)
  const [params, setParams] = useSearchParams()
  const filters = filtersOf(params)
  const jobs = useCodeJobs(filters)
  const pages = jobs.data?.pages
  // The shared project chip (spec 30): a job is in the Anemo project its repository is named after.
  const scope = useScope()
  const anemoProjects = useProjects().data
  const inScope = useCallback((repo: string) => repoInScope(repo, scope, anemoProjects ?? []), [scope, anemoProjects])
  const groups = useMemo(() => groupByProject(toThreads(pages?.flatMap((p) => p.jobs).filter((j) => inScope(j.project)) ?? [])), [pages, inScope])
  const projects = useMemo(() => {
    const names = new Set(pages?.flatMap((p) => p.projects) ?? [])
    if (filters.project) names.add(filters.project)
    return [...names].sort((a, b) => a.localeCompare(b))
  }, [pages, filters.project])
  // The open job's sub-agent (?agent=) is no part of the address of another job.
  const search = withoutAgent(params)
  const filtered = Boolean(filters.project || filters.state)

  // Running now, of the jobs loaded (the page's count).
  const running = useMemo(() => pages?.flatMap((p) => p.jobs).filter((j) => j.state === 'running' && inScope(j.project)).length ?? 0, [pages, inScope])
  const fullWidth = useFullWidthAction('code')
  // The repository filter lives in the ⋯ (the project chip already narrows by repository, and
  // three pills wrapped onto two lines in the list's narrow column). With one chosen, the list
  // shows that repository only, and its heading has the way back to all of them.
  const chooseRepository = async () => {
    const chosen = await chooseDialog({
      title: t('Repository'),
      options: [{ value: ' all', label: t('All repositories') }, ...projects.map((p) => ({ value: p, label: p, icon: <FolderGit2 className="h-4 w-4" /> }))],
    })
    if (chosen !== null) setFilter('project', chosen === ' all' ? '' : chosen)
  }
  const menu: MenuAction[] = [
    { label: filters.project ? t('Repository: {name}', { name: filters.project }) : t('Filter by repository'), icon: <FolderGit2 />, onSelect: () => void chooseRepository() },
    ...(onSetup ? [{ label: t('Set up coding engines'), icon: <SquareTerminal />, onSelect: onSetup }] : []),
    ...(fullWidth ? [fullWidth] : []),
  ]

  const setFilter = (name: 'project' | 'state', value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(name, value)
    else next.delete(name)
    setParams(next, { replace: true })
  }

  return (
    <div className="flex h-full flex-col">
      {/* The filters are the page's chips, at the top of the list (the narrow column wraps them). */}
      <PageHeader title={t('Code')}
        count={running > 0 ? plural(running, '1 running', '{n} running') : undefined}
        primary={
          <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setStarting(true)}>
            <span className="max-md:sr-only">{t('New job')}</span>
          </Button>
        }
        menu={menu}
        // Let longer project names and translated filters wrap within the list.
        chipsClassName="flex shrink-0 flex-wrap items-center gap-1 px-3 pt-2 min-[360px]:gap-2 [&>*]:shrink-0"
        chips={
          <>
            <Select variant="pill" aria-label={t('State')} value={filters.state ?? ''} onValueChange={(v) => setFilter('state', v)}
              options={[{ value: '', label: t('All states') }, ...JOB_STATES.map((s) => ({ value: s, label: t(STATE_FILTER[s]) }))]} />
            {/* Narrow screens show the list or the right side: the Git view has its own address. */}
            <Link to={`/code/git${search}`} title={t('Git: the branches and commits of a repository')}
              data-code-git className="press relative touch-target ml-auto inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-sm font-medium hover:bg-surface-hover pointer-coarse:h-9 lg:hidden">
              <GitBranch aria-hidden="true" className="h-3.5 w-3.5 max-[360px]:hidden" />{t('Git')}
            </Link>
          </>
        } />
      <div className="shrink-0 border-b border-border px-3 pb-2">
        {onEngine && <EngineSwitch value={engine} onChange={onEngine} />}
        <CodeUsageBar engine={engine} />
        {/* Mounted only while open (and while it animates out): its queries run only then. */}
        <Lingering value={starting}>{() => <NewJobDialog open={starting} onOpenChange={setStarting} defaultEngine={engine} />}</Lingering>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4">
        {jobs.isPending ? <Skeleton /> : jobs.isError ? (
          <div className="p-4 text-sm">
            <p className="text-error">{errorMessage(jobs.error)}</p>
            <Button size="sm" className="mt-2" onClick={() => void jobs.refetch()}>{t('Try again')}</Button>
          </div>
        ) : groups.length === 0 ? (
          filtered ? (
            <EmptyState title={t('No jobs match these filters')}
              action={<Button size="sm" onClick={() => setParams(new URLSearchParams(), { replace: true })}>{t('Clear filters')}</Button>} />
          ) : (
            <div data-empty-jobs>
              <EmptyState icon={<SquareTerminal className="size-5" />} title={t('No coding jobs yet')}
                description={t('Start a job here or connect Anemo Desktop to follow jobs running on your computer.')}
                action={
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setStarting(true)}>{t('Start a job')}</Button>
                    <Link to="/settings/devices" className="press-row inline-flex h-(--btn-h) items-center rounded-control border border-border bg-card px-4 text-base font-medium">{t('Open Devices')}</Link>
                  </div>
                } />
            </div>
          )
        ) : (
          <>
            {groups.map((group) => (
              <section key={group.project} aria-label={group.project} className="pt-2">
                <h3 className="flex items-center gap-2 px-4 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-subtle">
                  <span className="min-w-0 truncate normal-case tracking-normal text-sm text-muted">{group.project}</span>
                  <span className="tabular-nums">{group.threads.length}</span>
                  {filters.project === group.project && (
                    <button type="button" onClick={() => setFilter('project', '')} title={t('Show all repositories')}
                      className="press relative touch-target -my-1 ml-auto hover:bg-surface-hover inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs font-medium normal-case tracking-normal text-accent">
                      <X aria-hidden="true" className="h-3.5 w-3.5" />{t('All repositories')}
                    </button>
                  )}
                </h3>
                <ul className="px-1.5">
                  {group.threads.map((thread) => (
                    <ThreadRow key={thread.id} thread={thread} search={search}
                      selected={Boolean(jobId && thread.jobs.some((j) => j.id === jobId))} />
                  ))}
                </ul>
              </section>
            ))}
            {jobs.hasNextPage && (
              <div className="px-3 pt-2">
                <Button size="sm" variant="ghost" loading={jobs.isFetchingNextPage} onClick={() => void jobs.fetchNextPage()}>{t('Show older jobs')}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
