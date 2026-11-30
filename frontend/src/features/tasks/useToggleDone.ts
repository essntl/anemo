import { type Task, useTasks, useUpdateTask } from './api'
import { askAboutSubtasks, openSubtasksLeft } from './relations'

/**
 * Complete a task, or reopen a finished one. Finishing a task with open subtasks asks
 * first whether to finish them too (cancelling leaves everything as it was). Resolves to
 * whether the task was saved finished (false: cancelled, or it failed; the error is in
 * `update.error`), so a row can keep its check until the task leaves the list.
 */
export function useToggleDone() {
  const update = useUpdateTask()
  const all = useTasks().data ?? []
  const toggle = async (task: Task) => {
    if (task.status === 'done') {
      update.mutate({ id: task.id, body: { status: 'todo' } })
      return false
    }
    const choice = await askAboutSubtasks(openSubtasksLeft(all, [task.id]))
    if (choice === null) return false
    return update.mutateAsync({ id: task.id, body: { status: 'done', ...(choice ? { subtasks: choice } : {}) } }).then(
      () => true,
      () => false,
    )
  }
  return { toggle, update }
}
