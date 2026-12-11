/**
 * Tasks: a list grouped by when things are due, or a board by status.
 * View, date and tag filters are kept in the URL (?view=board&tag=…); the project filter is
 * the project chip at the start of the page's filters (kept for this page).
 *
 * A link to a task (/tasks?task=<id>: from a document, another task's notes, search)
 * shows it in the list: scrolled to, marked for a moment and with its notes open. It
 * does not open the editor; a click on the task does.
 */
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { Archive, CalendarDays, CheckSquare, ChevronRight, KanbanSquare, List, Plus, Search, Tag, Trash2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { inScope, useProjectStore, useScope } from '@/app/projectStore'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/toast'
import { EmptyState } from '@/components/ui/EmptyState'
import { MotionItem, MotionList } from '@/components/ui/MotionList'
import { Select } from '@/components/ui/Select'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { taskLink } from '@/lib/appLinks'
import { useDraft } from '@/lib/drafts'
import { cn } from '@/lib/cn'
import { useFullWidth, useFullWidthAction } from '@/features/appearance/useFullWidth'
import { plural, t } from '@/lib/i18n'
import { type Project, type Task, type TaskStatus, useCreateTask, useProjects, useTasks } from './api'
import { TaskBoard } from './components/TaskBoard'
import { TaskDialog } from './components/TaskDialog'
import { ItemTrashDialog } from '@/features/trash/ItemTrashDialog'
import { type TaskInfo, TaskRow } from './components/TaskRow'
import { type Bucket, BUCKET_LABELS, bucketOf, today } from './dates'
import { CaptureChips } from '../capture/CaptureChips'
import { readCapture } from '../capture/readCapture'
import { FilterField } from '@/components/ui/FilterField'
import { Segmented } from '@/components/ui/Segmented'
import { byId, isOpen } from './relations'
import { Lingering } from '@/components/ui/Lingering'
import type { MenuAction } from '@/components/ui/ActionMenu'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { useStoredState } from '@/hooks/useStoredState'

const BUCKETS: Bucket[] = ['overdue', 'today', 'upcoming', 'later', 'none']

/** Open tasks in the order they matter: earliest due first, then by priority. */
function byUrgency(a: Task, b: Task): number {
  return (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')
    || (a.due_time ?? '99').localeCompare(b.due_time ?? '99')
    || b.priority - a.priority
    || a.sort_order - b.sort_order
}

/** From this width a task opens in a panel beside the list. */
const VERY_WIDE = '(min-width: 1440px)'

const TASK_GROUP = 'relative divide-y divide-border/50 rounded-card border border-border/70 bg-card px-1 py-0.5 max-md:rounded-2xl'

/** The task editor: an existing task, or a new one starting in a status. */
type Editing = { task: Task | null; status?: TaskStatus } | null

export function TasksPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const view = params.get('view') === 'board' ? 'board' : 'list'
  // What the sidebar's switcher shows: the tasks of no project, of one project, or all.
  const scope = useScope()
  const projectFilter = scope.kind === 'project' ? scope.project.id : ''
  const setView = useProjectStore((s) => s.setView)
  const tagFilter = params.get('tag') ?? ''
  const due = BUCKETS.find((bucket) => bucket === params.get('due'))
  const [finishedLimit, setFinishedLimit] = useState(100)
  const [ignored, setIgnored] = useState(new Set<string>())
  const [showArchived, setShowArchived] = useState(false)
  const tasks = useTasks(showArchived)
  const projects = useProjects()
  const create = useCreateTask()
  // Unsent text stays on this device until the task is added (spec 30).
  const [quick, setQuick] = useDraft('tasks:add')
  const phone = !useMediaQuery(DESKTOP)
  const [search, setSearch] = useState('')
  const [searching, setSearching] = useState(false)
  const [showDone, setShowDone] = useStoredState('anemo.tasks.showDone', false, (v): v is boolean => typeof v === 'boolean')
  const [editing, setEditing] = useState<Editing>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  // Tasks whose notes are shown in the list.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const toggleNotes = (id: string) =>
    setExpanded((old) => {
      const next = new Set(old)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  const projectMap = useMemo(() => new Map<string, Project>((projects.data ?? []).map((p) => [p.id, p])), [projects.data])
  const all = useMemo(() => tasks.data ?? [], [tasks.data])
  const info = useMemo<TaskInfo>(() => ({ all, byId: byId(all) }), [all])
  // The task a link points to. It is made visible whatever the list was showing:
  // its notes opened, "Finished" unfolded, the search emptied (here, once per link),
  // and filters or the board view that would hide it dropped (the effect below).
  const linked = all.find((t) => t.id === params.get('task'))
  const [revealed, setRevealed] = useState<string | null>(null)
  if (linked && revealed !== linked.id) {
    setRevealed(linked.id)
    setExpanded((old) => new Set(old).add(linked.id))
    setSearch('')
    // A finished task is under "Finished", unless it is a subtask of an open task.
    const parent = linked.parent_id ? all.find((t) => t.id === linked.parent_id) : undefined
    const underOpenParent = parent !== undefined && parent.status !== 'done' && parent.status !== 'cancelled'
    if ((linked.status === 'done' || linked.status === 'cancelled') && !underOpenParent) setShowDone(true)
  }
  useEffect(() => {
    if (!linked) return
    if (!inScope(scope, linked.project_id)) setView('all')
    const hiddenByTag = tagFilter !== '' && !linked.tags.includes(tagFilter)
    if (hiddenByTag || due || view === 'board') {
      const next = new URLSearchParams(params)
      next.delete('view')
      next.delete('due')
      if (hiddenByTag) next.delete('tag')
      setParams(next, { replace: true })
    }
    // Only when a link arrives; afterwards filters and views are the user's again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked?.id])
  const tags = useMemo(() => [...new Set(all.flatMap((t) => t.tags))].sort(), [all])
  const tagOptions = tagFilter && !tags.includes(tagFilter) ? [tagFilter, ...tags] : tags
  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    return all.filter(
      (t) =>
        inScope(scope, t.project_id) &&
        (!tagFilter || t.tags.includes(tagFilter)) &&
        (!q || t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)
          || t.tags.some((tag) => ('#' + tag.toLowerCase()).includes(q))
          || (t.project_id && projectMap.get(t.project_id)?.name.toLowerCase().includes(q))),
    )
  }, [all, scope, tagFilter, search, projectMap])
  const now = today()
  const counts = new Map<Bucket, number>()
  for (const task of matches) {
    if (!isOpen(task)) continue
    const key = bucketOf(task, now)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  // Date filters focus on open work. Board reordering still needs the full columns.
  const shown = due ? matches.filter((task) => isOpen(task) && bucketOf(task, now) === due) : matches
  const listInfo = { ...info, all: shown }
  const resetFilters = () => {
    const next = new URLSearchParams(params)
    next.delete('tag')
    next.delete('due')
    setParams(next, { replace: true })
    setSearch('')
  }
  // Open tasks the switcher keeps out of sight, so they are not forgotten.
  const elsewhere = scope.kind === 'all' ? 0 : all.filter((t) => t.status !== 'done' && t.status !== 'cancelled' && !inScope(scope, t.project_id)).length
  const openShown = shown.filter(isOpen)
  // A subtask whose parent is in the list is shown folded in under it, not on its own.
  const listedParents = new Set(openShown.map((t) => t.id))
  const onItsOwn = (t: Task) => t.parent_id === null || !listedParents.has(t.parent_id)
  const open = openShown.filter(onItsOwn).sort(byUrgency)
  const finished = shown
    .filter((t) => (t.status === 'done' || t.status === 'cancelled') && onItsOwn(t))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))

  const emptyList = tasks.isSuccess && all.length === 0 && !due && !tagFilter && !search.trim()
  const archiveToggle = (
    <button type="button" aria-pressed={showArchived}
      onClick={() => {
        const next = !showArchived
        setShowArchived(next)
        if (next) setShowDone(true)
      }}
      className={cn('press-row inline-flex min-h-9 items-center gap-2 rounded-control px-3 text-sm font-medium pointer-coarse:min-h-11',
        showArchived ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-hover hover:text-text',
        emptyList && 'border border-border bg-card')}>
      <Archive aria-hidden className="size-4" />
      {showArchived ? t('Hide archived') : t('Show archived')}
    </button>
  )
  const visibleFinished = finished.slice(0, Math.max(finishedLimit, finished.findIndex((task) => task === linked) + 1))
  const { task, parsed, project } = readCapture(quick, projects.data, ignored, now)
  const defaultToday = due === 'today' && !task.due_date && !!task.title
  const preview = defaultToday ? { ...parsed, date: now } : parsed
  const quickAdd = () => {
    if (!task.title || create.isPending) return
    create.mutate({ ...task, due_date: preview.date, project_id: task.project_id ?? (projectFilter || null) }, {
      onSuccess: (saved) => {
        setQuick('')
        setIgnored(new Set())
        if ((due && bucketOf(saved) !== due) || !inScope(scope, saved.project_id)
          || (tagFilter && !saved.tags.includes(tagFilter)) || search.trim()) {
          toast({ message: t('Task added: {title}', { title: saved.title }),
            action: { label: t('Open'), onClick: () => void navigate(taskLink(saved.id)) } })
        }
      },
    })
  }
  const viewSwitch = (
    <Segmented<'list' | 'board'> label={t('View')} value={view}
      onChange={(id) => setParam('view', id === 'list' ? '' : id)}
      size={phone ? 'sm' : 'md'} className="shrink-0 p-0.5"
      options={[
        { value: 'list', ariaLabel: t('List'), label: <><List />{!phone && t('List')}</> },
        { value: 'board', ariaLabel: t('Board'), label: <><KanbanSquare />{!phone && t('Board')}</> },
      ]} />
  )

  // Very wide screens: a task opens beside the list (not over it), so the list stays in reach.
  const beside = useMediaQuery(VERY_WIDE) && view === 'list'
  const fullWidth = useFullWidth('tasks')
  const fullWidthAction = useFullWidthAction('tasks')
  const menu: MenuAction[] = [
    { label: t('Trash'), icon: <Trash2 />, onSelect: () => setTrashOpen(true) },
    // The board always uses the whole width.
    ...(fullWidthAction && view !== 'board' ? [fullWidthAction] : []),
  ]
  return (
    <div className="flex h-full">
    <div className="min-w-0 flex-1 overflow-y-auto">
    <PageBody full={view === 'board' || fullWidth}>
      <PageHeader title={t('Tasks')}
        count={tasks.isSuccess ? plural(openShown.length, '1 open', '{n} open') : undefined}
        primary={
          <Button size="sm" variant="primary" className="shrink-0" icon={<Plus className="h-4 w-4" />}
            onClick={() => setEditing({ task: null })}>
            <span className="max-md:sr-only">{t('New task')}</span>
          </Button>
        }
        menu={menu}
        chipsClassName="mb-3 flex flex-wrap items-center gap-1.5 md:mb-4 md:gap-2"
        chips={
          <>
            {(tags.length > 0 || tagFilter) && (
              <Select variant="pill" aria-label={t('Tag')} value={tagFilter} onValueChange={(v) => setParam('tag', v)}
                display={phone && due && !tagFilter ? <Tag aria-hidden className="size-4" /> : undefined}
                options={[{ value: '', label: t('All tags') }, ...tagOptions.map((tag) => ({ value: tag, label: `#${tag}` }))]} />
            )}
            {(counts.size > 1 || due) && (
              <Select variant="pill" aria-label={t('Due date')} value={due ?? ''}
                onValueChange={(v) => setParam('due', v)}
                icon={(!phone || !due) && <CalendarDays aria-hidden className="size-4 shrink-0" />}
                className={cn(due && 'bg-accent-soft text-accent', phone && 'gap-0 pl-2.5 pr-1')}
                display={due ? t(BUCKET_LABELS[due]) : phone ? <span className="sr-only">{t('All')}</span> : t('Due date')}
                options={[{ value: '', label: t('All') }, ...BUCKETS.filter((key) => counts.has(key) || key === due)
                  .map((key) => ({ value: key, label: t(BUCKET_LABELS[key]) + ' · ' + (counts.get(key) ?? 0) }))]} />
            )}
            {!phone && viewSwitch}
            {(!phone || searching || search !== '') && (
              <FilterField value={search} onChange={setSearch} placeholder={t('Search')} label={t('Search tasks')}
                role="textbox" autoFocus={phone && searching}
                className="h-9 min-w-40 flex-1 rounded-full border-border/70 bg-surface max-md:basis-full md:ml-auto md:max-w-56 pointer-coarse:h-10" />
            )}
          </>
        }>
        {phone && (
          <button type="button" aria-label={searching ? t('Close the search') : t('Search tasks')} aria-pressed={searching}
            onClick={() => {
              if (searching) {
                setSearching(false)
                setSearch('')
              } else {
                setSearching(true)
              }
            }}
            className={cn('press relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors touch-target',
              searching || search ? 'border-transparent bg-accent-soft text-accent' : 'border-border/70 bg-surface-2/60 text-muted hover:text-text')}>
            {searching ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
          </button>
        )}
        {phone && viewSwitch}
      </PageHeader>

      {(tasks.error ?? create.error) && <p className="mb-2 text-sm text-error">{errorMessage(tasks.error ?? create.error)}</p>}

      {tasks.isSuccess && !shown.length && (search.trim() || tagFilter || due) && (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-2 px-3 py-2 text-sm text-muted">
          {t('No tasks match these filters.')}
          <button type="button" className="relative font-medium text-accent hover:underline touch-target" onClick={resetFilters}>
            {t('Clear filters')}
          </button>
        </div>
      )}

      {/* List and Board cross-fade into each other (spec 30 §3). */}
      {view === 'board' ? (
        <div key="board" className="swap-in">
          <TaskBoard tasks={shown} info={info} projects={projectMap} onOpen={(task) => setEditing({ task })}
            onAdd={(status) => setEditing({ task: null, status })} />
        </div>
      ) : (
        <div key="list" className="swap-in">
          <div className="mb-4 rounded-card border border-border-strong bg-card px-3 py-1.5 shadow-soft focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft max-md:rounded-2xl">
            <div className="flex items-center gap-2">
              <Plus className="h-4 w-4 shrink-0 text-muted" />
              <textarea rows={1} enterKeyHint="done" value={quick} readOnly={create.isPending} onChange={(e) => {
                setQuick(e.target.value)
                if (!e.target.value.trim()) setIgnored(new Set())
              }} onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                quickAdd()
              }}
                placeholder={phone ? t('Add a task…') : t('Add a task: “Call the bank fri !high #errands”')} aria-label={t('Add a task')}
                className="field-sizing-content max-h-32 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base placeholder:text-muted focus:outline-none" />
              {quick.trim() && <Button size="sm" variant="primary" loading={create.isPending} onClick={quickAdd}>{t('Add')}</Button>}
            </div>
            {(parsed.parts.length > 0 || defaultToday) && (
              <div className="pb-1 pt-1 md:pl-6">
                <CaptureChips parsed={preview} project={project?.name} onIgnore={(id) => setIgnored(new Set([...ignored, id]))} />
              </div>
            )}
          </div>

          {emptyList && (
            <EmptyState icon={<CheckSquare className="h-5 w-5" />} title={t('No tasks yet')} action={archiveToggle}
              description={t('Add one above, or ask an agent: “remind me to renew my passport next Friday”.')} />
          )}
          {BUCKETS.map((bucket) => {
            const items = open.filter((t) => bucketOf(t) === bucket)
            if (!items.length) return null
            return (
              <section key={bucket} className="relative mb-4 max-md:mb-3.5">
                <h2 className={cn('mb-2 flex items-center gap-2 px-1 text-base font-semibold tracking-tight', bucket === 'overdue' ? 'text-error' : 'text-text')}>
                  {t(BUCKET_LABELS[bucket])} <span className="rounded-full border border-border bg-card px-2 text-xs font-medium tabular-nums text-muted">{items.length}</span>
                </h2>
                <div className={TASK_GROUP}>
                  <MotionList>
                    {items.map((t) => (
                      <MotionItem key={t.id}>
                        <TaskRow task={t} projects={projectMap} info={listInfo} onOpen={(task) => setEditing({ task })}
                          notesShown={(id) => expanded.has(id)} onToggleNotes={toggleNotes} linkedId={linked?.id} />
                      </MotionItem>
                    ))}
                  </MotionList>
                </div>
              </section>
            )
          })}
          {!emptyList && !due && (finished.length > 0 || showArchived || tasks.isSuccess) && (
            <section className="relative mb-4">
              <div className="mb-1 flex items-center gap-2">
                {finished.length > 0 && (
                  <button type="button" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}
                    className="flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold uppercase tracking-wider text-subtle hover:text-text">
                    <ChevronRight className={cn('h-3 w-3 transition-transform', showDone && 'rotate-90')} />
                    {t('Finished')} <span className="font-normal">{finished.length}</span>
                  </button>
                )}
                {archiveToggle}
              </div>
              {finished.length > 0 && (
                <div className={cn('relative', showDone && TASK_GROUP)}>
                  <MotionList>
                    {showDone && visibleFinished.map((t) => (
                      <MotionItem key={t.id}>
                        <TaskRow task={t} projects={projectMap} info={listInfo} onOpen={(task) => setEditing({ task })}
                          notesShown={(id) => expanded.has(id)} onToggleNotes={toggleNotes} linkedId={linked?.id} />
                      </MotionItem>
                    ))}
                  </MotionList>
                  {showDone && visibleFinished.length < finished.length && (
                    <Button variant="ghost" className="w-full" onClick={() => setFinishedLimit(visibleFinished.length + 100)}>{t('Show more')}</Button>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {elsewhere > 0 && (
        <p className="mt-2 flex items-center gap-2 rounded-control bg-surface-2 px-3 py-2 text-sm text-muted">
          <span className="min-w-0 flex-1">
            {scope.kind !== 'uncategorized'
              ? plural(elsewhere, '1 more open task is outside this project.', '{n} more open tasks are outside this project.')
              : plural(elsewhere, '1 more open task is filed in a project.', '{n} more open tasks are filed in projects.')}
          </span>
          <button type="button" onClick={() => setView('all')} className="shrink-0 font-medium text-accent hover:underline">{t('Show all')}</button>
        </p>
      )}

      <Lingering value={beside ? null : editing}>
        {(shown) => (
          <TaskDialog key={shown.task?.id ?? 'new'} task={shown.task} onClose={() => setEditing(null)}
            onOpenTask={(task) => setEditing({ task })}
            defaults={{ status: shown.status, due_date: !shown.task && due === 'today' ? now : undefined, project_id: projectFilter || null }} />
        )}
      </Lingering>
      <ItemTrashDialog kind="task" open={trashOpen} onOpenChange={setTrashOpen} />
    </PageBody>
    </div>
    {beside && editing && (
      <div className="h-full shrink-0 pb-3 pr-3">
        <TaskDialog panel key={editing.task?.id ?? 'new'} task={editing.task} onClose={() => setEditing(null)}
          onOpenTask={(task) => setEditing({ task })}
          defaults={{ status: editing.status, due_date: !editing.task && due === 'today' ? now : undefined, project_id: projectFilter || null }} />
      </div>
    )}
    </div>
  )
}
