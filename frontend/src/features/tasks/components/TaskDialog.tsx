import { lazy, Suspense, useState } from 'react'
import { useNavigate } from 'react-router'
import { CornerDownRight, Timer, Trash2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { confirmDialog, promptDialog } from '@/components/ui/dialogs'
import { Field, Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { cn } from '@/lib/cn'
import { formatDuration } from '@/lib/format'
import { HandoffPanel } from '@/features/handoff/HandoffPanel'
import { plural, t } from '@/lib/i18n'
import { tidyMarkdown } from '@/features/documents/markdown'
import { useFocusOnTask } from '@/features/focus/focusOnTask'
import { LinksPanel } from '@/features/links/LinksPanel'
import { PluginPanels } from '@/features/plugins/slots'
import { TaskAttachments } from '@/features/links/TaskAttachments'
import { droppedLabels } from '@/features/links/linkTypes'
import { propertiesFor, propertyChanges, useProperties, valuesFor } from '@/features/properties/api'
import { PropertyChips } from '@/features/properties/PropertyChips'
import { type Synced } from '@/features/provenance/labels'
import { ActorLine, SourceBadge, SourceDetails } from '@/features/provenance/Provenance'
import { HistoryLink } from '@/features/activity/HistoryLink'
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type Task,
  type TaskStatus,
  useCreateTask,
  useDeleteTask,
  useDetachTaskSource,
  useProjects,
  useSaveProject,
  useTasks,
  useUpdateTask,
} from '../api'
import { REMINDER_OPTIONS } from '../dates'
import { askAboutSubtasks, openSubtasksLeft, parentCandidates } from '../relations'
import { repeatOptions } from '../repeat'
import { BlockedByEditor, ChecklistEditor, SubtaskList } from './TaskStructure'
import { useRecordRecent } from '@/app/recentStore'

// The notes editor (Tiptap, ~500 kB) is not loaded with the pages that can open a task
// (Home, Tasks, Calendar), but once the browser is idle after them, so the first task
// opened doesn't show an empty space first.
const loadEditor = () => import('@/features/documents/components/RichEditor')
const RichEditor = lazy(() => loadEditor().then((m) => ({ default: m.RichEditor })))
if (typeof window !== 'undefined') {
  const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 2000))
  idle(() => void loadEditor())
}

const NEW_PROJECT = '__new__'

/** Reminder choices plus the current value when it is not one of them (set by an agent). */
const ESTIMATES = [15, 30, 45, 60, 90, 120, 180, 240]

/** How long it takes (day planning fits the task by it; without one it counts as 30 min). */
function estimateOptions(current: string) {
  const minutes = current && !ESTIMATES.includes(Number(current)) ? [...ESTIMATES, Number(current)].sort((a, b) => a - b) : ESTIMATES
  return [{ value: '', label: t('None') }, ...minutes.map((m) => ({ value: String(m), label: formatDuration(m * 60) }))]
}

function reminderOptions(current: string) {
  const options = REMINDER_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))
  if (REMINDER_OPTIONS.some((o) => o.value === current)) return options
  return [...options, { value: current, label: plural(Number(current), '{n} minute before', '{n} minutes before') }]
}

interface TaskDialogProps {
  /** null: a new task. */
  task: Task | null
  /** Starting values for a new task (e.g. the day clicked in the calendar). */
  defaults?: { due_date?: string; project_id?: string | null; status?: TaskStatus }
  onClose: () => void
  /** Open another task in the editor instead (a subtask, its parent, one it waits on). */
  onOpenTask?: (task: Task) => void
  /**
   * Shown as a panel beside the task list (very wide screens) instead of over it: the
   * same editor in one column, and the list stays in reach.
   */
  panel?: boolean
}

const tagList = (text: string) => text.split(',').map((t) => t.trim()).filter(Boolean)

/** The property values besides the tags (which have their own field). */
const withoutTags = (values: Record<string, unknown> | undefined) =>
  Object.fromEntries(Object.entries(values ?? {}).filter(([key]) => key !== 'tags'))

export function TaskDialog({ task, defaults, onClose, onOpenTask, panel }: TaskDialogProps) {
  const projects = useProjects()
  const focusOnTask = useFocusOnTask()
  const all = useTasks().data ?? []
  const create = useCreateTask()
  const update = useUpdateTask()
  const remove = useDeleteTask()
  const detach = useDetachTaskSource()
  // The source fields as they are now (detaching clears them while the editor is open).
  const [synced, setSynced] = useState<Synced>(task ?? {})
  // The launcher's Recent (an existing task; a new one has nothing to reopen yet).
  useRecordRecent(task && { kind: 'task', id: task.id, title: task.title, to: `/tasks?task=${task.id}` })
  const saveProject = useSaveProject()
  const navigate = useNavigate()
  const [title, setTitle] = useState(task?.title ?? '')
  const [description, setDescription] = useState(task?.description ?? '')
  const [status, setStatus] = useState<TaskStatus>(task?.status ?? defaults?.status ?? 'todo')
  const [priority, setPriority] = useState(String(task?.priority ?? 0))
  const [dueDate, setDueDate] = useState(task?.due_date ?? defaults?.due_date ?? '')
  const [dueTime, setDueTime] = useState(task?.due_time?.slice(0, 5) ?? '')
  const [remind, setRemind] = useState(task?.remind_minutes != null ? String(task.remind_minutes) : '')
  const [repeat, setRepeat] = useState(task?.rrule ?? '')
  const [doDate, setDoDate] = useState(task?.do_date ?? '')
  const [estimate, setEstimate] = useState(task?.estimate_minutes != null ? String(task.estimate_minutes) : '')
  const [projectId, setProjectId] = useState(task?.project_id ?? defaults?.project_id ?? '')
  const [tags, setTags] = useState((task?.tags ?? []).join(', '))
  const startValues = withoutTags(task?.properties)
  const [values, setValues] = useState<Record<string, unknown>>(startValues)
  const definitions = useProperties().data ?? []
  const available = propertiesFor(definitions, projectId || null, 'task').filter((p) => p.key !== 'tags')
  const [checklist, setChecklist] = useState(task?.checklist ?? [])
  const [parentId, setParentId] = useState(task?.parent_id ?? '')
  const [blockedBy, setBlockedBy] = useState(task?.blocked_by ?? [])
  const parents = parentCandidates(all, task)
  const parent = all.find((t) => t.id === parentId)
  const hasSubtasks = task !== null && all.some((t) => t.parent_id === task.id)
  const pending = create.isPending || update.isPending
  const error = create.error ?? update.error ?? remove.error ?? saveProject.error ?? detach.error

  const chooseProject = async (value: string) => {
    if (value !== NEW_PROJECT) return setProjectId(value)
    const name = await promptDialog({ title: t('New project'), label: t('Name'), confirmLabel: t('Create') })
    if (!name) return
    const project = await saveProject.mutateAsync({ name, color: '#6b7280' }).catch(() => null)
    if (project) setProjectId(project.id)
  }

  /** Saves the task, then closes the dialog (or does `after` instead). */
  const save = async (after: () => void = onClose) => {
    // Finished here with open subtasks: finish them too, or keep them open?
    const finishing = task !== null && status === 'done' && task.status !== 'done'
    const choice = await askAboutSubtasks(finishing ? openSubtasksLeft(all, [task.id]) : 0)
    if (choice === null) return
    const body = {
      title: title.trim(),
      description,
      status,
      priority: Number(priority),
      due_date: dueDate || null,
      due_time: dueDate && dueTime ? `${dueTime}:00` : null,
      remind_minutes: dueDate && remind !== '' ? Number(remind) : null,
      rrule: dueDate && repeat ? repeat : null,
      do_date: doDate || null,
      estimate_minutes: estimate ? Number(estimate) : null,
      project_id: projectId || null,
      tags: tagList(tags),
      checklist: checklist.filter((i) => i.text.trim()),
      parent_id: parentId || null,
      blocked_by: blockedBy,
    }
    if (task) {
      const changes = propertyChanges(startValues, values)
      const properties = Object.keys(changes).length ? { properties: changes } : {}
      update.mutate({ id: task.id, body: { ...body, ...properties, ...(choice ? { subtasks: choice } : {}) } }, { onSuccess: after })
    } else {
      create.mutate({ ...body, properties: valuesFor(definitions, values, projectId || null, 'task') }, { onSuccess: after })
    }
  }
  // Another task opens in the editor: keep what was typed here first, like Save would.
  const openTask = onOpenTask
    ? (other: Task) => {
        if (title.trim()) void save(() => onOpenTask(other))
        else onOpenTask(other)
      }
    : undefined
  // A link in the notes leads away from the editor: keep what was typed, like Save would.
  const openLink = (path: string) => {
    const leave = () => {
      onClose()
      void navigate(path)
    }
    if (title.trim()) void save(leave)
    else leave()
  }
  const confirmDelete = async () => {
    if (!task) return
    const ok = await confirmDialog({ title: t('Delete this task?'), message: task.title, confirmLabel: t('Delete'), danger: true })
    if (ok) remove.mutate(task.id, { onSuccess: onClose })
  }

  const wide = !panel
  const body = (
    // Laid out like a document: the title, status and notes take most of the window; what
    // files the task (schedule, project, priority, tags) and the buttons are in a panel
    // at the side. On a phone the panel comes below the notes and the buttons stay in view.
    // Beside the panel the notes are exactly as tall as it is (the left column takes no
    // height of its own), and longer notes scroll inside their box.
      <div className={cn('flex flex-col gap-5', wide && 'md:grid md:min-h-[min(68dvh,44rem)] md:grid-cols-[minmax(0,1fr)_18rem] md:gap-6')}>
        <div className="relative min-w-0">
        <div className={cn('flex flex-col gap-3', wide && 'md:absolute md:inset-0')}>
          <input aria-label={t('Title')} autoFocus={!task} value={title} maxLength={300} placeholder={t('What needs doing?')}
            onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && title.trim() && void save()}
            className="w-full bg-transparent text-xl font-semibold placeholder:font-medium placeholder:text-subtle focus:outline-none md:text-2xl" />
          {/* The status and the notes box are moved out by their own padding, so their text
              starts on the same line as the heading and the title above them. */}
          <div className="flex flex-wrap items-center gap-2 md:-ml-3">
            <Select variant="pill" aria-label={t('Status')} value={status} onValueChange={(v) => setStatus(v as TaskStatus)}
              options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label: t(label) }))} />
            {parent && (
              <button type="button" disabled={!openTask} onClick={() => openTask?.(parent)} title={t('Subtask of “{title}”', { title: parent.title })}
                className="flex min-w-0 items-center gap-1 text-sm text-muted enabled:hover:text-accent">
                <CornerDownRight className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{t('Subtask of {title}', { title: parent.title })}</span>
              </button>
            )}
            {task && <SourceBadge item={synced} />}
            {task?.created_by === 'agent' && !task.created_by_actor && <span className="text-xs text-muted">{t('Added by an agent.')}</span>}
          </div>
          <div className="md:-ml-1"><ChecklistEditor items={checklist} onChange={setChecklist} /></div>
          {/* Stored as Markdown, like documents. An empty editor gives an empty text. */}
          <Suspense fallback={<div className="min-h-24 md:-ml-3 md:flex-1" />}>
            <RichEditor variant="notes" className="md:-ml-3 md:flex-1" label={t('Notes')} initial={task?.description ?? ''} onOpenAppLink={openLink}
              onChange={(markdown) => setDescription(markdown.trim() ? tidyMarkdown(markdown) : '')} />
          </Suspense>
        </div>
        </div>

        <aside aria-label={t('Details')} className={cn('flex flex-col gap-4', wide && 'md:border-l md:border-border md:pl-6')}>
          <Field label={t('Due date')}>
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Field label={t('Time (optional)')}>
            <Input type="time" value={dueTime} disabled={!dueDate} onChange={(e) => setDueTime(e.target.value)} />
          </Field>
          <Field label={t('Reminder')} hint={dueDate && !dueTime ? t('Counted from 09:00 on the due day') : undefined}>
            <Select value={remind} onValueChange={setRemind} disabled={!dueDate} options={reminderOptions(remind)} />
          </Field>
          <Field label={t('Repeat')} hint={repeat && dueDate ? t('Finishing it adds the next one') : undefined}>
            <Select value={dueDate ? repeat : ''} onValueChange={setRepeat} disabled={!dueDate} options={repeatOptions(repeat)} />
          </Field>
          <Field label={t('Do on')} hint={t('The day you mean to work on it, apart from the deadline')}>
            <Input type="date" value={doDate} onChange={(e) => setDoDate(e.target.value)} />
          </Field>
          <Field label={t('Estimate')}>
            <Select value={estimate} onValueChange={setEstimate} options={estimateOptions(estimate)} />
          </Field>
          <Field label={t('Project')}>
            <Select value={projectId} onValueChange={(v) => void chooseProject(v)}
              options={[
                { value: '', label: t('No project') },
                ...(projects.data ?? []).filter((p) => !p.archived || p.id === projectId).map((p) => ({ value: p.id, label: p.name })),
                { value: NEW_PROJECT, label: t('New project…') },
              ]} />
          </Field>
          <Field label={t('Priority')}>
            <Select value={priority} onValueChange={setPriority}
              options={PRIORITY_LABELS.map((label, i) => ({ value: String(i), label: t(label) }))} />
          </Field>
          <Field label={t('Tags')} hint={t('Comma-separated')}>
            <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('errands, phone')} />
          </Field>
          {droppedLabels(values, available, definitions).length > 0 && (
            <p role="status" className="text-sm text-warning">
              {t('Not allowed in this project, so they go when you save: {properties}', { properties: droppedLabels(values, available, definitions).join(', ') })}
            </p>
          )}
          {available.length > 0 && (
            <section aria-label={t('Properties')} className="flex flex-wrap items-center gap-1.5">
              <PropertyChips available={available} values={values}
                onChange={(key, value) => {
                  setValues((current) => {
                    const next = { ...current }
                    if (value === null) delete next[key]
                    else next[key] = value
                    return next
                  })
                }} />
            </section>
          )}
          <Field label={t('Subtask of')} hint={hasSubtasks ? t('It has subtasks of its own, so it can’t be one.') : undefined}>
            <Select value={parentId} onValueChange={setParentId} disabled={hasSubtasks} aria-label={t('Subtask of')}
              options={[
                { value: '', label: t('Not a subtask') },
                // The current parent stays listed even when it is finished.
                ...[...(parent && !parents.includes(parent) ? [parent] : []), ...parents].map((p) => ({ value: p.id, label: p.title })),
              ]} />
          </Field>
          {!parentId && (
            <SubtaskList task={task} all={all} projectId={projectId || null} tags={tagList(tags)} onOpen={openTask} />
          )}
          <BlockedByEditor task={task} all={all} blockedBy={blockedBy} onChange={setBlockedBy} onOpen={openTask} />
          {task && <HandoffPanel taskId={task.id} open={status !== 'done' && status !== 'cancelled'} />}
          <TaskAttachments taskId={task?.id ?? null} projectId={projectId || null} />
          {task && <LinksPanel type="task" id={task.id} editable onOpen={openLink} />}
          {task && <PluginPanels type="task" id={task.id} revision={task.updated_at} />}
          {task && (
            <SourceDetails item={synced} detaching={detach.isPending}
              onDetach={() => detach.mutate(task.id, { onSuccess: (detached) => setSynced(detached) })} />
          )}
          {task && <ActorLine created={task.created_by_actor} updated={task.updated_by_actor} />}
          {task && <HistoryLink type="task" id={task.id} className="self-start" />}
          {task && status !== 'done' && status !== 'cancelled' && (
            <Button variant="secondary" icon={<Timer className="h-4 w-4" />} onClick={() => focusOnTask(task)}>
              {t('Focus on this')}
            </Button>
          )}
          {error && <p className="text-sm text-error">{errorMessage(error)}</p>}

          {/* Phone: a bar that stays at the bottom of the sheet (which has no padding of its
              own there, so nothing shows under the bar). Desktop: the foot of the panel. */}
          <div className={cn('sticky bottom-0 -mx-5 mt-auto flex items-center justify-end gap-2 border-t border-border bg-card px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3', wide && 'md:static md:mx-0 md:border-0 md:p-0 md:pt-2')}>
            {task && (
              <Button variant="ghost" className="mr-auto" icon={<Trash2 className="h-4 w-4" />} loading={remove.isPending}
                onClick={() => void confirmDelete()}>
                {t('Delete')}
              </Button>
            )}
            <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
            <Button variant="primary" loading={pending} disabled={!title.trim()} onClick={() => void save()}>
              {task ? t('Save') : t('Add task')}
            </Button>
          </div>
        </aside>
      </div>
  )
  if (panel) {
    return (
      // Not modal: the list beside it stays in use. Esc closes it, as it closes the dialog.
      <aside role="dialog" aria-label={task ? t('Task') : t('New task')}
        onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && onClose()}
        className="flex h-full w-[27rem] shrink-0 flex-col overflow-y-auto rounded-panel border border-border bg-card px-5 pt-4 shadow-soft">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{task ? t('Task') : t('New task')}</h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-muted press-row hover:text-text">
            <X className="h-4 w-4" />
            <span className="sr-only">{t('Close')}</span>
          </button>
        </div>
        {body}
      </aside>
    )
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} className="max-md:pb-0 md:w-[min(96vw,1020px)]" title={task ? t('Task') : t('New task')}>
      {body}
    </Dialog>
  )
}
