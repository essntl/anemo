/**
 * Live cards in the transcript (spec 33 §5.5): what a tool made or changed, shown as the
 * thing itself, with its current state and quick actions, instead of only the tool's line.
 * Built from the call's `result_data` (which the model never sees: its text stays the same,
 * so no tokens change) and the caches the app already has (the task list).
 *
 * - a task: its title and due day as they are now, a tick to finish it (or open it again),
 *   Open, and Undo (the run's change, through the activity log);
 * - an event, an automation, a document: Open (and Undo for an event);
 * - a bulk change: each item, with what failed.
 */
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { CalendarDays, CheckCircle2, Circle, Clock, FileText, Undo2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { dateLocale, t } from '@/lib/i18n'
import { useUndoRunChange } from '@/features/activity/api'
import { useTasks } from '@/features/tasks/api'
import { useToggleDone } from '@/features/tasks/useToggleDone'
import type { ToolCallView } from '../api'

type Ref = { id: string; title?: string; name?: string }
type Item = { id?: string; ok: boolean; title?: string; error?: string }

export type LiveTarget =
  | { kind: 'task'; ref: Ref }
  | { kind: 'event'; ref: Ref }
  | { kind: 'automation'; ref: Ref }
  | { kind: 'document'; path: string }
  | { kind: 'items'; of: 'task' | 'event'; items: Item[] }

/** What a finished call made or changed, if it has a card. */
export function liveTarget(call: ToolCallView): LiveTarget | null {
  const data = call.result_data as Record<string, unknown> | null | undefined
  if (!data || call.is_error || call.status !== 'succeeded') return null
  if (data.task && typeof data.task === 'object') return { kind: 'task', ref: data.task as Ref }
  if (data.event && typeof data.event === 'object') return { kind: 'event', ref: data.event as Ref }
  if (data.automation && typeof data.automation === 'object') return { kind: 'automation', ref: data.automation as Ref }
  if (Array.isArray(data.items) && (call.tool_name === 'update_tasks' || call.tool_name === 'update_events')) {
    return { kind: 'items', of: call.tool_name === 'update_tasks' ? 'task' : 'event', items: data.items as Item[] }
  }
  if (typeof data.path === 'string' && (data.op === 'create' || data.op === 'modify') && data.path.startsWith('documents/')) {
    return { kind: 'document', path: data.path }
  }
  return null
}

const card = 'ml-7 mt-1 flex max-w-md items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm'
const action = 'press inline-flex h-7 shrink-0 items-center gap-1 rounded-control px-2 text-xs font-medium text-muted hover:bg-surface-hover hover:text-text pointer-coarse:h-10'

function UndoButton({ runId, objectType, objectId }: { runId: string; objectType: 'task' | 'event'; objectId: string }) {
  const undo = useUndoRunChange()
  return (
    <button type="button" className={action} disabled={undo.isPending || undo.isSuccess}
      onClick={() => undo.mutate({ runId, objectType, objectId }, {
        onSuccess: (r) => toast({ message: r.message }),
        onError: (err) => toast({ message: errorMessage(err), level: 'error' }),
      })}>
      <Undo2 aria-hidden className="h-3.5 w-3.5" />{undo.isSuccess ? t('Undone') : t('Undo')}
    </button>
  )
}

function TaskCard({ runId, item: r }: { runId: string; item: Ref }) {
  const tasks = useTasks()
  const task = tasks.data?.find((x) => x.id === r.id)
  const { toggle } = useToggleDone()
  const done = task?.status === 'done'
  const gone = tasks.isSuccess && !task
  return (
    <div className={card} data-testid="live-card">
      <button type="button" disabled={!task} aria-pressed={done} aria-label={done ? t('Open it again') : t('Mark done')}
        onClick={() => task && void toggle(task)} className="press shrink-0 text-muted hover:text-accent disabled:opacity-50">
        {done ? <CheckCircle2 className="h-4 w-4 text-success" /> : <Circle className="h-4 w-4" />}
      </button>
      <Link to={`/tasks?task=${r.id}`} className={cn('min-w-0 flex-1 truncate hover:text-accent', done && 'text-muted line-through', gone && 'text-muted')}>
        {task?.title ?? r.title ?? t('Task')}
      </Link>
      {gone && <span className="shrink-0 text-xs text-muted">{t('deleted')}</span>}
      {task?.due_date && (
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {new Date(`${task.due_date}T12:00:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })}{task.due_time ? ` ${task.due_time.slice(0, 5)}` : ''}
        </span>
      )}
      {!gone && <UndoButton runId={runId} objectType="task" objectId={r.id} />}
    </div>
  )
}

function OpenCard({ icon, title, to, children }: { icon: ReactNode; title: string; to: string; children?: ReactNode }) {
  return (
    <div className={card} data-testid="live-card">
      <span aria-hidden className="shrink-0 text-muted [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
      <Link to={to} className="min-w-0 flex-1 truncate hover:text-accent">{title}</Link>
      {children}
    </div>
  )
}

export function LiveCard({ runId, target }: { runId: string; target: LiveTarget }) {
  switch (target.kind) {
    case 'task':
      return <TaskCard runId={runId} item={target.ref} />
    case 'event':
      return (
        <OpenCard icon={<CalendarDays />} title={target.ref.title ?? t('Event')} to={`/calendar?event=${target.ref.id}`}>
          <UndoButton runId={runId} objectType="event" objectId={target.ref.id} />
        </OpenCard>
      )
    case 'automation':
      return <OpenCard icon={<Clock />} title={target.ref.name ?? t('Automation')} to="/automations" />
    case 'document':
      return <OpenCard icon={<FileText />} title={target.path.split('/').pop() ?? target.path} to={`/${target.path}`} />
    case 'items':
      return (
        <ul className="ml-7 mt-1 flex max-w-md flex-col gap-0.5 rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm" data-testid="live-card">
          {target.items.map((item, i) => (
            <li key={item.id ?? i} className="flex items-center gap-2">
              {item.ok ? <CheckCircle2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-success" /> : <X aria-hidden className="h-3.5 w-3.5 shrink-0 text-error" />}
              {item.id ? (
                <Link to={target.of === 'task' ? `/tasks?task=${item.id}` : `/calendar?event=${item.id}`} className="min-w-0 flex-1 truncate hover:text-accent">{item.title ?? item.id}</Link>
              ) : <span className="min-w-0 flex-1 truncate">{item.title}</span>}
              {!item.ok && item.error && <span className="min-w-0 shrink truncate text-xs text-error">{item.error}</span>}
            </li>
          ))}
        </ul>
      )
  }
}
