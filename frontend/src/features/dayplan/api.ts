import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { slower } from '@/features/appearance/power'
import { api, type Schemas, unwrap } from '@/api/client'

export type DayPlan = Schemas['DayPlanOut']
export type PlanItem = Schemas['PlanItemOut']
export type PlanForm = Schemas['FormOut']
export type PlanIn = Schemas['DayPlanIn']
export type Hours = Schemas['HoursIn']
export type DayHistory = Schemas['HistoryOut']
export type DayPlanSettings = Schemas['DayPlanSettings']

export const dayPlanKey = ['day-plan'] as const

/** Today's plan. While a run works on it (planning, re-planning, the log) it is asked
 *  again every few seconds, so the widget shows the result as soon as it is there. */
export function useDayPlan(enabled = true) {
  return useQuery({
    queryKey: [...dayPlanKey, 'today'],
    enabled,
    queryFn: async () => unwrap(await api.GET('/api/day-plan/today')),
    refetchInterval: (query) => (query.state.data?.busy || query.state.data?.state === 'planning' ? slower(3000) : false),
  })
}

/** What the "Plan your day" form offers (today's events and the open tasks). */
export function usePlanForm(enabled: boolean) {
  return useQuery({
    queryKey: [...dayPlanKey, 'form'],
    enabled,
    staleTime: 0,
    queryFn: async () => unwrap(await api.GET('/api/day-plan/form')),
  })
}

/** A month of day plans ("2026-11"): the days, the weeks and the planning streaks. */
export const dayHistoryQuery = (month: string) => ({
  queryKey: [...dayPlanKey, 'history', month],
  queryFn: async () => unwrap(await api.GET('/api/day-plan/history', { params: { query: { month } } })),
})

export function useDayHistory(month: string) {
  return useQuery(dayHistoryQuery(month))
}

function useSetPlan() {
  const qc = useQueryClient()
  return (plan: DayPlan) => {
    qc.setQueryData([...dayPlanKey, 'today'], plan)
    void qc.invalidateQueries({ queryKey: dayPlanKey })
  }
}

export function usePlanToday() {
  const set = useSetPlan()
  return useMutation({
    mutationFn: async (body: PlanIn) => unwrap(await api.POST('/api/day-plan/plan', { body })),
    onSuccess: set,
  })
}

export type Draft = Schemas['DraftOut']
export type DraftIn = Schemas['DraftIn']

/** A draft of today's plan without the model (docs/specs/36-planning.md): nothing changes. */
export function useDraft() {
  return useMutation({
    mutationFn: async (body: DraftIn) => unwrap(await api.POST('/api/day-plan/draft', { body })),
  })
}

/** Make a draft today's plan as it is, without a planning run. */
export function useApplyDraft() {
  const set = useSetPlan()
  return useMutation({
    mutationFn: async (draft: Draft) =>
      unwrap(await api.POST('/api/day-plan/draft/apply', {
        body: { items: draft.items.map((i) => ({ task_id: i.task_id, start: i.start, end: i.end })) },
      })),
    onSuccess: set,
  })
}

export function useReplan() {
  const set = useSetPlan()
  return useMutation({
    mutationFn: async (text: string) => unwrap(await api.POST('/api/day-plan/replan', { body: { text } })),
    onSuccess: set,
  })
}

export function useAddNote() {
  const set = useSetPlan()
  return useMutation({
    mutationFn: async (text: string) => unwrap(await api.POST('/api/day-plan/note', { body: { text } })),
    onSuccess: set,
  })
}

export type Override = Schemas['OverrideOut']
export type OverrideIn = Schemas['OverrideIn']

/** The one-off changes of the planning times going on now or still to come. */
export function useOverrides(enabled = true) {
  return useQuery({
    queryKey: [...dayPlanKey, 'overrides'],
    enabled,
    queryFn: async () => unwrap(await api.GET('/api/day-plan/overrides')),
  })
}

export function useAddOverride() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: OverrideIn) => unwrap(await api.POST('/api/day-plan/overrides', { body })),
    // The next prompt (on today's plan) follows.
    onSuccess: () => void qc.invalidateQueries({ queryKey: dayPlanKey }),
  })
}

export function useRemoveOverride() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.DELETE('/api/day-plan/overrides/{override_id}', { params: { path: { override_id: id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: dayPlanKey }),
  })
}
