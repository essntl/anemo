import { useEffect, useRef, useState } from 'react'
import { Draggable } from '@fullcalendar/interaction'
import { FilterField } from '@/components/ui/FilterField'
import { GripVertical } from 'lucide-react'
import type { Task } from '@/features/tasks/api'
import { t } from '@/lib/i18n'

/**
 * In the column beside the calendar (wide screens): the open tasks that have no date yet. Dragging one
 * onto a day gives it that day; onto a time, that time too (CalendarPage handles the drop).
 */
export function UnscheduledTasks({ tasks, onOpen }: { tasks: Task[]; onOpen: (task: Task) => void }) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = query ? tasks.filter((task) => task.title.toLowerCase().includes(query)) : tasks
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!list.current) return
    // FullCalendar's own drag source: the calendar reports where a row was dropped. No
    // event is made from the row itself: the task shows up once its date is saved.
    const draggable = new Draggable(list.current, { itemSelector: '[data-task-id]', eventData: () => ({ create: false }) })
    return () => draggable.destroy()
  }, [])
  return (
    <section aria-label={t('Tasks without a date')} className="flex min-h-60 flex-1 flex-col rounded-card border border-border bg-card p-2 shadow-soft">
      <h2 className="px-2 pb-1 pt-1.5 text-xs font-semibold">{t('No date yet')} <span className="font-normal text-muted">{tasks.length}</span></h2>
      {(tasks.length > 6 || search) && (
        <FilterField label={t('Search tasks')} value={search} onChange={setSearch} className="mb-2 h-9 shrink-0" />
      )}
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto">
        {matches.map((task) => (
          <div key={task.id} data-task-id={task.id} title={t('Drag onto the calendar to give it a date')}
            className="mb-1 flex h-9 cursor-grab items-center gap-1.5 rounded-control bg-surface-2 pl-1.5 pr-2 text-sm active:cursor-grabbing">
            <GripVertical aria-hidden className="h-3.5 w-3.5 shrink-0 text-subtle" />
            <button type="button" onClick={() => onOpen(task)} className="min-w-0 flex-1 truncate text-left hover:text-accent">{task.title}</button>
          </div>
        ))}
        {query && !matches.length && <p className="px-2 py-1 text-sm text-muted">{t('No tasks match these filters.')}</p>}
        {!query && tasks.length === 0 && <p className="px-2 py-1 text-sm text-muted">{t('Every open task has a date.')}</p>}
      </div>
      {matches.length > 0 && <p className="px-2 pt-2 text-xs text-muted">{t('Drag a task onto a day to give it a date.')}</p>}
    </section>
  )
}
