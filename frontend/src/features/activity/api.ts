import { keepPreviousData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'
import { t } from '@/lib/i18n'

export type ActivityEntry = Schemas['ActivityOut']
export type ActorKind = 'user' | 'assistant' | 'automation' | 'script' | 'plugin' | 'trigger'
export type ObjectType = 'task' | 'event' | 'document' | 'file' | 'project' | 'device'

export const activityKey = ['activity'] as const
const PAGE = 50

export interface ActivityFilters {
  actorKind?: ActorKind
  objectType?: ObjectType
  objectId?: string
  /** ISO time: only entries from then on. */
  since?: string
}

/** The activity log, newest first, loaded page by page. */
export function useActivity(filters: ActivityFilters) {
  return useInfiniteQuery({
    queryKey: [...activityKey, filters],
    // The last list stays while another one loads: no blank frame (spec 30 §3).
    placeholderData: keepPreviousData,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await api.GET('/api/activity', {
          params: {
            query: {
              limit: PAGE,
              ...(filters.actorKind ? { actor_kind: filters.actorKind } : {}),
              ...(filters.objectType ? { object_type: filters.objectType } : {}),
              ...(filters.objectId ? { object_id: filters.objectId } : {}),
              ...(filters.since ? { since: filters.since } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
            },
          },
        }),
      ),
    getNextPageParam: (last) => last.next_cursor ?? null,
  })
}

/** Undo one entry; `force` overwrites what changed since. Everything that shows items is refreshed. */
export function useUndoEntry() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, force = false }: { id: string; force?: boolean }) =>
      unwrap(await api.POST('/api/activity/{entry_id}/undo', { params: { path: { entry_id: id }, query: { force } } })),
    // An undo can change tasks, events, documents, files and projects: they all reload.
    onSettled: () => qc.invalidateQueries(),
  })
}

/** Undo a batch (each entry on its own; the results say which were undone). */
export function useUndoGroup() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ groupId, force = false }: { groupId: string; force?: boolean }) =>
      unwrap(await api.POST('/api/activity/groups/{group_id}/undo', { params: { path: { group_id: groupId }, query: { force } } })),
    onSettled: () => qc.invalidateQueries(),
  })
}

/** The page's address filtered to one item ("History" links from a task, event or document). */
export const historyLink = (objectType: ObjectType, objectId: string) =>
  `/activity?object_type=${objectType}&object_id=${encodeURIComponent(objectId)}`

/** Undo what a run did to one object (a live card in the chat, spec 33 §5.5): its latest
 *  entry by that run that is not undone yet. Looked up only when asked. */
export function useUndoRunChange() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ runId, objectType, objectId }: { runId: string; objectType: ObjectType; objectId: string }) => {
      const page = unwrap(await api.GET('/api/activity', { params: { query: { limit: PAGE, object_type: objectType, object_id: objectId } } }))
      const entry = page.items.find((e) => e.run_id === runId && !e.undone_at)
      if (!entry) throw new Error(t('Nothing to undo: it was undone or changed since.'))
      return unwrap(await api.POST('/api/activity/{entry_id}/undo', { params: { path: { entry_id: entry.id }, query: { force: false } } }))
    },
    onSettled: () => qc.invalidateQueries(),
  })
}
