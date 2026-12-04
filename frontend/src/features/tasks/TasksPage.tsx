/**
 * Tasks: a list grouped by when things are due, or a board by status.
 * View and tag filter are kept in the URL (?view=board&tag=…); the project filter is
 * the project chip at the start of the page's filters (kept for this page).
 *
 * A link to a task (/tasks?task=<id>: from a document, another task's notes, search)
 * shows it in the list: scrolled to, marked for a moment and with its notes open. It
 * does not open the editor; a click on the task does.
 */
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { CheckSquare, ChevronRight, KanbanSquare, List, Plus, Search, Trash2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { inScope, useProjectStore, useScope } from '@/app/projectStore'
import { Button } from '@/components/ui/Button'
import { EmptyState } from '@/components/ui/EmptyState'
import { MotionItem, MotionList } from '@/components/ui/MotionList'
import { Select } from '@/components/ui/Select'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { useDraft } from '@/lib/drafts'
import { cn } from '@/lib/cn'
import { useFullWidth, useFullWidthAction } from '@/features/appearance/useFullWidth'
import { plural, t } from '@/lib/i18n'
import { PRIORITY_LABELS, type Project, type Task, type TaskStatus, useCreateTask, useProjects, useTasks } from './api'
import { TaskBoard } from './components/TaskBoard'
import { TaskDialog } from './components/TaskDialog'
import { ItemTrashDialog } from '@/features/trash/ItemTrashDialog'
import { type TaskInfo, TaskRow } from './components/TaskRow'
import { type Bucket, BUCKET_LABELS, bucketOf, formatDay } from './dates'
import { parseQuickAdd } from './quickAdd'
import { byId } from './relations'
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

const QUICK_CHIP = "shrink-0 rounded-md bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent"

/** The task editor: an existing task, or a new one starting in a status. */
type Editing = { task: Task | null; status?: TaskStatus } | null

export function TasksPage() {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') === 'board' ? 'board' : 'list'
  // What the sidebar's switcher shows: the tasks of no project, of one project, or all.
  const scope = useScope()
  const projectFilter = scope.kind === 'project' ? scope.project.id : ''
  const setView = useProjectStore((s) => s.setView)
  const tagFilter = params.get('tag') ?? ''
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
    if (hiddenByTag || view === 'board') {
      const next = new URLSearchParams(params)
      next.delete('view')
      if (hiddenByTag) next.delete('tag')
      setParams(next, { replace: true })
    }
    // Only when a link arrives; afterwards filters and views are the user's again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked?.id])
  const tags = useMemo(() => [...new Set(all.flatMap((t) => t.tags))].sort(), [all])
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    return all.filter(
      (t) =>
        inScope(scope, t.project_id) &&
        (!tagFilter || t.tags.includes(tagFilter)) &&
        (!q || t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)),
    )
  }, [all, scope, tagFilter, search])
  // Open tasks the switcher keeps out of sight, so they are not forgotten.
  const elsewhere = scope.kind === 'all' ? 0 : all.filter((t) => t.status !== 'done' && t.status !== 'cancelled' && !inScope(scope, t.project_id)).length
  const openShown = shown.filter((t) => t.status !== 'done' && t.status !== 'cancelled')
  // A subtask whose parent is in the list is shown folded in under it, not on its own.
  const listedParents = new Set(openShown.map((t) => t.id))
  const onItsOwn = (t: Task) => t.parent_id === null || !listedParents.has(t.parent_id)
  const open = openShown.filter(onItsOwn).sort(byUrgency)
  const finished = shown
    .filter((t) => (t.status === 'done' || t.status === 'cancelled') && onItsOwn(t))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))

  const understood = parseQuickAdd(quick)
  const quickAdd = () => {
    // Once: a quick second Enter while the first is saving made a second task (audit B5).
    if (!quick.trim() || create.isPending) return
    // A day, a priority and tags typed at the end are taken off the title (quickAdd.ts).
    const { title, due_date, priority, tags } = parseQuickAdd(quick)
    create.mutate({ title, due_date, priority, tags, project_id: projectFilter || null }, { onSuccess: () => setQuick('') })
  }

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
            {tags.length > 0 && (
              <Select variant="pill" aria-label={t('Tag')} value={tagFilter} onValueChange={(v) => setParam('tag', v)}
                options={[{ value: '', label: t('All tags') }, ...tags.map((t) => ({ value: t, label: `#${t}` }))]} />
            )}
            <div className="inline-flex shrink-0 rounded-lg bg-surface-2 p-0.5" role="radiogroup" aria-label={t('View')}>
              {([['list', t('List'), List], ['board', t('Board'), KanbanSquare]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" role="radio" aria-checked={view === id} title={label} onClick={() => setParam('view', id === 'list' ? '' : id)}
                  className={cn('relative flex h-7 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium touch-target pointer-coarse:h-8 pointer-coarse:px-2.5',
                    view === id ? 'bg-surface text-text shadow-soft' : 'text-muted hover:text-text')}>
                  {/* On a phone just the icon; the name stays for screen readers. */}
                  <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5" /> <span className="max-sm:sr-only">{label}</span>
                </button>
              ))}
            </div>
            {phone && view === 'list' && (
              <button type="button" aria-label={searching ? t('Close the search') : t('Search tasks')} aria-pressed={searching}
                onClick={() => {
                  if (searching) {
                    setSearching(false)
                    setSearch('')
                  } else {
                    setSearching(true)
                  }
                }}
                className={cn('press relative ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors touch-target',
                  searching || search ? 'border-transparent bg-accent-soft text-accent' : 'border-border/70 bg-surface-2/60 text-muted hover:text-text')}>
                {searching ? <X className="h-4 w-4" /> : <Search className="h-4 w-4" />}
              </button>
            )}
            {/* At least 10rem, so it moves to a row of its own rather than being squeezed (Artem, 30 Nov:
                "Se" beside a project chip and the tag filter); on a phone's list view it opens from the
                search button so the filter row stays a single calm line. */}
            {(!phone || view === 'board' || searching || search !== '') && (
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search')} aria-label={t('Search tasks')} autoFocus={phone && searching}
                className="h-8 min-w-40 flex-1 rounded-full border border-border/70 bg-surface px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft max-sm:basis-full sm:ml-auto sm:max-w-56 pointer-coarse:h-9" />
            )}
          </>
        } />

      {(tasks.error ?? create.error) && <p className="mb-2 text-sm text-error">{errorMessage(tasks.error ?? create.error)}</p>}

      {/* List and Board cross-fade into each other (spec 30 §3). */}
      {view === 'board' ? (
        <div key="board" className="swap-in">
          <TaskBoard tasks={shown} info={info} projects={projectMap} onOpen={(task) => setEditing({ task })}
            onAdd={(status) => setEditing({ task: null, status })} />
        </div>
      ) : (
        <div key="list" className="swap-in">
          <div className="mb-4 flex items-center gap-2 rounded-card border border-border bg-card px-3 py-1.5 shadow-soft max-md:mb-3.5 max-md:rounded-2xl max-md:border-border/50 max-md:bg-card/85 max-md:shadow-none">
            <Plus className="h-4 w-4 shrink-0 text-muted" />
            <input value={quick} onChange={(e) => setQuick(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && quickAdd()}
              // A phone's field is too narrow for the example (it was cut off).
              placeholder={phone ? t('Add a task…') : t('Add a task: “Call the bank fri !high #errands”')} aria-label={t('Add a task')}
              className="h-9 min-w-0 flex-1 bg-transparent text-base placeholder:text-subtle focus:outline-none" />
            {/* What was understood from the end of the text, before it is added. */}
            {understood.due_date && <span className={QUICK_CHIP}>{formatDay(understood.due_date)}</span>}
            {understood.priority > 0 && <span className={QUICK_CHIP}>{t(PRIORITY_LABELS[understood.priority])}</span>}
            {understood.tags.map((t) => <span key={t} className={QUICK_CHIP}>#{t}</span>)}
            {quick.trim() && <Button size="sm" variant="primary" loading={create.isPending} onClick={quickAdd}>{t('Add')}</Button>}
          </div>

          {tasks.isSuccess && all.length === 0 && (
            <EmptyState icon={<CheckSquare className="h-5 w-5" />} title={t('No tasks yet')}
              description={t('Add one above, or ask an agent: “remind me to renew my passport next Friday”.')} />
          )}
          {BUCKETS.map((bucket) => {
            const items = open.filter((t) => bucketOf(t) === bucket)
            if (!items.length) return null
            return (
              <section key={bucket} className="relative mb-4 max-md:mb-3.5">
                <h2 className={cn('mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider', bucket === 'overdue' ? 'text-error' : 'text-subtle')}>
                  {t(BUCKET_LABELS[bucket])} <span className="font-normal">{items.length}</span>
                </h2>
                <div className="relative max-md:divide-y max-md:divide-border/35 max-md:rounded-2xl max-md:border max-md:border-border/50 max-md:bg-card/85 max-md:px-1 max-md:py-0.5">
                  <MotionList>
                    {items.map((t) => (
                      <MotionItem key={t.id}>
                        <TaskRow task={t} projects={projectMap} info={info} onOpen={(task) => setEditing({ task })}
                          notesShown={(id) => expanded.has(id)} onToggleNotes={toggleNotes} linkedId={linked?.id} />
                      </MotionItem>
                    ))}
                  </MotionList>
                </div>
              </section>
            )
          })}
          {(finished.length > 0 || showArchived || tasks.isSuccess) && (
            <section className="relative mb-4">
              <div className="mb-1 flex items-center gap-2">
                {finished.length > 0 && (
                  <button type="button" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}
                    className="flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold uppercase tracking-wider text-subtle hover:text-text">
                    <ChevronRight className={cn('h-3 w-3 transition-transform', showDone && 'rotate-90')} />
                    {t('Finished')} <span className="font-normal">{finished.length}</span>
                  </button>
                )}
                <button type="button" aria-pressed={showArchived}
                  onClick={() => {
                    const next = !showArchived
                    setShowArchived(next)
                    if (next) setShowDone(true)
                  }}
                  className={cn('rounded-full px-2 py-0.5 text-xs transition-colors',
                    showArchived ? 'bg-accent-soft font-medium text-accent' : 'text-subtle hover:bg-surface-hover hover:text-text')}>
                  {showArchived ? t('Hide archived') : t('Show archived')}
                </button>
              </div>
              {finished.length > 0 && (
                <div className={cn('relative', showDone && 'max-md:divide-y max-md:divide-border/35 max-md:rounded-2xl max-md:border max-md:border-border/50 max-md:bg-card/85 max-md:px-1 max-md:py-0.5')}>
                  <MotionList>
                    {showDone && finished.slice(0, 100).map((t) => (
                      <MotionItem key={t.id}>
                        <TaskRow task={t} projects={projectMap} info={info} onOpen={(task) => setEditing({ task })}
                          notesShown={(id) => expanded.has(id)} onToggleNotes={toggleNotes} linkedId={linked?.id} />
                      </MotionItem>
                    ))}
                  </MotionList>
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
            defaults={{ status: shown.status, project_id: projectFilter || null }} />
        )}
      </Lingering>
      <ItemTrashDialog kind="task" open={trashOpen} onOpenChange={setTrashOpen} />
    </PageBody>
    </div>
    {beside && editing && (
      <div className="h-full shrink-0 pb-3 pr-3">
        <TaskDialog panel key={editing.task?.id ?? 'new'} task={editing.task} onClose={() => setEditing(null)}
          onOpenTask={(task) => setEditing({ task })}
          defaults={{ status: editing.status, project_id: projectFilter || null }} />
      </div>
    )}
    </div>
  )
}
