import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowUpRight, Check, ChevronRight, Plus } from 'lucide-react'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import type { Task } from '@/features/tasks/api'
import { bucketOf, formatDue } from '@/features/tasks/dates'
import { useToggleDone } from '@/features/tasks/useToggleDone'

/**
 * A widget's title row: icon, name, extra bits, and ↗ to its full page. On a phone the
 * row is lighter: a smaller icon, and the name itself (with a ›) leads to the page
 * instead of a button of its own.
 */
export function WidgetHeader({ title, icon, to, children }: { title: string; icon: ReactNode; to?: string; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 px-4 pb-2 pt-3.5 max-md:min-h-10 max-md:px-3.5 max-md:pb-1 max-md:pt-2.5">
      <span className="text-accent [&>svg]:h-4 [&>svg]:w-4 max-md:text-subtle max-md:[&>svg]:h-3.5 max-md:[&>svg]:w-3.5" aria-hidden>{icon}</span>
      <h2 className="min-w-0 flex-1 truncate text-base font-semibold max-md:text-xs max-md:font-semibold max-md:uppercase max-md:tracking-wider max-md:text-muted">
        {to ? (
          <>
            <span className="max-md:hidden">{title}</span>
            <Link to={to} className="inline-flex max-w-full items-center gap-0.5 py-1 hover:text-text md:hidden">
              <span className="truncate">{title}</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />
            </Link>
          </>
        ) : title}
      </h2>
      {children}
      {to && (
        <Link to={to} aria-label={t('Open {title}', { title })} title={t('Open {title}', { title })}
          className="press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text max-md:hidden pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target">
          <ArrowUpRight className="h-4 w-4" />
        </Link>
      )}
    </div>
  )
}

/** A task with a check box that completes it; the title opens it in Tasks. */
export function TaskLine({ task, showDue = true }: { task: Task; showDue?: boolean }) {
  const { toggle } = useToggleDone()
  const done = task.status === 'done'
  const overdue = !done && bucketOf(task) === 'overdue'
  return (
    <li className="flex items-center gap-2.5 rounded-control px-2 py-2 press-row max-md:rounded-none max-md:px-1.5 max-md:py-2.5">
      <button type="button" role="checkbox" aria-checked={done} aria-label={done ? t('Reopen “{title}”', { title: task.title }) : t('Complete “{title}”', { title: task.title })}
        onClick={() => void toggle(task)}
        className={cn('flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border-2 transition-colors pointer-coarse:h-5 pointer-coarse:w-5 relative touch-target',
          done ? 'border-success bg-success text-white' : overdue ? 'border-error/85 hover:border-error' : 'border-border-strong hover:border-accent')}>
        {done && <Check className="h-3 w-3" strokeWidth={3} />}
      </button>
      <Link to={`/tasks?task=${task.id}`} className={cn('min-w-0 flex-1 truncate text-base hover:text-accent', done && 'text-muted line-through')}>
        {task.title}
      </Link>
      {showDue && task.due_date && (
        <span className={cn('shrink-0 text-xs tabular-nums', overdue ? 'font-medium text-error' : 'text-subtle')}>
          {overdue ? t('Overdue') : formatDue(task)}
        </span>
      )}
    </li>
  )
}

/** A one-line "add …" field (Enter adds). */
export function QuickAdd({ placeholder, onAdd, busy }: { placeholder: string; onAdd: (text: string) => Promise<unknown> | void; busy?: boolean }) {
  const [text, setText] = useState('')
  return (
    <form className="mb-1.5 flex items-center gap-2 rounded-control bg-surface-2 px-3 max-md:rounded-xl max-md:border max-md:border-border/40 max-md:bg-surface-2/45 max-md:px-2.5"
      onSubmit={(e) => {
        e.preventDefault()
        const t = text.trim()
        if (!t || busy) return
        void Promise.resolve(onAdd(t)).then(() => setText(''))
      }}>
      <Plus className="h-4 w-4 shrink-0 text-subtle" />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        className="h-9 min-w-0 flex-1 bg-transparent text-base placeholder:text-subtle focus:outline-none max-md:text-sm pointer-coarse:h-9" />
    </form>
  )
}

export function MoreLink({ to, count }: { to: string; count: number }) {
  if (count <= 0) return null
  return <Link to={to} className="relative touch-target block px-2 pt-1 text-sm font-medium text-accent hover:underline">{t('+{count} more', { count })}</Link>
}
