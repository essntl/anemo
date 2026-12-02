import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'
import { slower } from '@/features/appearance/power'

export type Signal = Schemas['Signal']

/** The attention feed (docs/specs/38-needs-you.md). Asked again when tasks, the calendar or
 *  the feed change (useAppEvents) and every few minutes (time moves deadlines closer). */
export const attentionKey = ['attention'] as const

export function useAttention() {
  return useQuery({
    queryKey: attentionKey,
    queryFn: async () => unwrap(await api.GET('/api/attention')),
    staleTime: 60_000,
    refetchInterval: () => slower(5 * 60_000),
  })
}

function useRefresh() {
  const qc = useQueryClient()
  return () => {
    void qc.invalidateQueries({ queryKey: attentionKey })
    void qc.invalidateQueries({ queryKey: ['tasks'] })
  }
}

/** Hide a signal until a time. */
export function useSnoozeSignal() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (body: { key: string; until: string }) => unwrap(await api.POST('/api/attention/snooze', { body })),
    onSuccess: refresh,
  })
}

/** Finish the task of a task signal. */
export function useFinishSignal() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (key: string) => unwrap(await api.POST('/api/attention/done', { body: { key } })),
    onSuccess: refresh,
  })
}

/** "Later": tomorrow at 09:00 local time. */
export function tomorrowMorning(now = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0)
  return d.toISOString()
}
