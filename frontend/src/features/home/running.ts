import type { CodeJob } from '@/features/code/threads'

/** How far a job is, when it says: the share of its to-do list that is done (0–1). */
export function jobProgress(job: Pick<CodeJob, 'todos'>): number | null {
  const todos = job.todos ?? []
  if (todos.length === 0) return null
  return todos.filter((todo) => todo.status === 'completed').length / todos.length
}
