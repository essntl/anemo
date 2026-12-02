import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'

export type Handoff = Schemas['HandoffOut']

/** A task's handoff (docs/specs/40-handoff.md). Asked again when a run's status changes
 *  (useAppEvents: run.status), never on a timer. */
export const handoffKey = ['handoff'] as const

export function useHandoff(taskId: string) {
  return useQuery({
    queryKey: [...handoffKey, taskId],
    queryFn: async () => unwrap(await api.GET('/api/tasks/{task_id}/handoff', { params: { path: { task_id: taskId } } })),
  })
}

export function useHandOver(taskId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/tasks/{task_id}/handoff', { params: { path: { task_id: taskId } } })),
    onSuccess: (data) => {
      qc.setQueryData([...handoffKey, taskId], data)
      void qc.invalidateQueries({ queryKey: ['tasks'] })
    },
  })
}

const ACTIVE = new Set(['queued', 'running', 'paused', 'waiting_approval', 'waiting_subagent'])
export const isWorking = (h: Handoff | null | undefined) => Boolean(h && ACTIVE.has(h.status))
