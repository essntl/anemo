import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { slower } from '@/features/appearance/power'
import { api, type Schemas, unwrap } from '@/api/client'
import { withReauth } from '@/features/auth/reauthStore'
import { settingsKey } from '@/features/settings/api'

export type Timeline = Schemas['TimelineOut']
export type ToolCallView = Schemas['ToolCallOut']
export type PermissionSettings = Schemas['PermissionSettings']
export type PermissionSummary = Schemas['PermissionSummary']
export type Level = Schemas['LevelOut']['level']
export type FileChangeView = Schemas['FileChangeOut']

export const timelineKey = (runId: string) => ['timeline', runId] as const
export const approvalsKey = ['approvals'] as const

/**
 * Reload a run's timeline because something happened in the run. A plain invalidate
 * is not enough while the first load is still in flight: TanStack Query then reuses
 * that request, whose answer may predate the event (an approval would never show).
 * Cancelling it first makes the reload start after the event.
 */
export async function refreshTimeline(qc: QueryClient, runId: string): Promise<void> {
  await qc.cancelQueries({ queryKey: timelineKey(runId) })
  await qc.invalidateQueries({ queryKey: timelineKey(runId) })
}
export const permissionSummaryKey = ['permissions', 'summary'] as const

/** A run's timeline: the steps of its activity list (also loaded ahead, by the chat route's loader). */
export const timelineQuery = (runId: string) => ({
  queryKey: timelineKey(runId),
  queryFn: async () => unwrap(await api.GET('/api/runs/{run_id}/timeline', { params: { path: { run_id: runId } } })),
})

/** `poll`: fetch again every 2 s (for a run nothing else keeps up to date, i.e. a sub-agent). */
export function useTimeline(runId: string | null, poll = false) {
  return useQuery({
    ...timelineQuery(runId ?? 'none'),
    enabled: Boolean(runId),
    refetchInterval: () => (poll ? slower(2000) : false),
  })
}

export function usePendingApprovals() {
  return useQuery({
    queryKey: approvalsKey,
    queryFn: async () => unwrap(await api.GET('/api/approvals')),
  })
}

export function useDecide(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: {
      approvalId: string
      decision: 'approve' | 'deny'
      scope?: 'once' | 'run' | 'folder' | 'hour' | 'command'
      /** "This folder" and "The next hour" on a computer: the call's folder or its parent. */
      folder?: string
      reason?: string
      /** Plan reviews: the steps as edited by the user. */
      plan?: { title: string; status?: 'pending' | 'in_progress' | 'done' | 'skipped' }[]
      /** Questions: the user's answer (with 'approve'; 'deny' leaves it to the agent). */
      answer?: string
    }) =>
      unwrap(
        await api.POST('/api/approvals/{approval_id}', {
          params: { path: { approval_id: v.approvalId } },
          body: {
            decision: v.decision,
            scope: v.scope ?? 'once',
            reason: v.reason ?? null,
            plan: v.plan ? { steps: v.plan.map((s) => ({ title: s.title, status: s.status ?? 'pending' })) } : null,
            answer: v.answer ?? null,
            folder: v.folder ?? null,
          },
        }),
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: timelineKey(runId) })
      void qc.invalidateQueries({ queryKey: approvalsKey })
    },
  })
}

/** What an agent run may do: global settings, or those of an agent profile. */
export function usePermissionSummary(profileId: string | null = null) {
  return useQuery({
    queryKey: [...permissionSummaryKey, profileId],
    queryFn: async () =>
      unwrap(
        await api.GET('/api/permissions/summary', {
          params: { query: profileId ? { profile_id: profileId } : {} },
        }),
      ),
  })
}

export function usePermissionCatalog() {
  return useQuery({
    queryKey: ['permissions', 'catalog'],
    staleTime: Infinity,
    queryFn: async () => unwrap(await api.GET('/api/permissions/catalog')),
  })
}

export async function previewPermissions(body: PermissionSettings) {
  return unwrap(await api.POST('/api/permissions/preview', { body }))
}

export function useSavePermissions() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: PermissionSettings) =>
      withReauth(async () => unwrap(await api.PUT('/api/settings/permissions', { body }))),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: settingsKey })
      void qc.invalidateQueries({ queryKey: permissionSummaryKey })
    },
  })
}

export function useRevertChange(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { changeId: string; force?: boolean }) =>
      unwrap(
        await api.POST('/api/runs/{run_id}/files/{change_id}/revert', {
          params: { path: { run_id: runId, change_id: v.changeId }, query: { force: v.force ?? false } },
        }),
      ),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: timelineKey(runId) })
      void qc.invalidateQueries({ queryKey: ['files'] })
    },
  })
}
