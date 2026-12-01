import { useMemo } from 'react'
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Schemas, unwrap } from '@/api/client'
import type { Scope } from '@/app/projectStore'

export type Occurrence = Schemas['OccurrenceOut']
export type CalendarEvent = Schemas['EventOut']
export type EventInput = Schemas['EventIn']
export type OccurrenceChange = Schemas['OccurrenceIn']

export const calendarKey = ['calendar'] as const

/** The browser's time zone, e.g. "Europe/Amsterdam": new events are stored in it. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** Event occurrences in a range (ISO instants); repeating events come expanded. */
/** The occurrences of what the sidebar's switcher shows: a project's, those of no project, or all. */
export function useOccurrencesIn(range: { start: string; end: string } | null, scope: Scope) {
  const query = useOccurrences(range, scope.kind === 'project' ? scope.project.id : null)
  const unfiledOnly = scope.kind === 'uncategorized'
  const data = useMemo(() => (unfiledOnly ? query.data?.filter((o) => !o.project_id) : query.data), [query.data, unfiledOnly])
  return { ...query, data }
}

/** The query of the occurrences in a range: the page's, and what a view switch loads ahead (viewMotion.ts). */
export function occurrencesQuery(range: { start: string; end: string } | null, projectId: string | null = null) {
  return queryOptions({
    queryKey: [...calendarKey, 'range', range?.start, range?.end, projectId],
    enabled: range !== null,
    queryFn: async () =>
      unwrap(
        await api.GET('/api/calendar/events', {
          params: { query: { start: range!.start, end: range!.end, ...(projectId ? { project_id: projectId } : {}) } },
        }),
      ),
  })
}

export function useOccurrences(range: { start: string; end: string } | null, projectId: string | null = null) {
  return useQuery({
    ...occurrencesQuery(range, projectId),
    // Keep showing the previous range while the next one loads (no flicker when paging).
    placeholderData: (previous) => previous,
  })
}

/** The stored event behind an occurrence (for a repeating event: the whole series). */
export function useEvent(id: string | null) {
  return useQuery({
    queryKey: [...calendarKey, 'event', id],
    enabled: Boolean(id),
    queryFn: async () =>
      unwrap(await api.GET('/api/calendar/events/{event_id}', { params: { path: { event_id: id! } } })),
  })
}

function useRefresh() {
  const qc = useQueryClient()
  return () => void qc.invalidateQueries({ queryKey: calendarKey })
}

/** Create an event, or change an existing one (for a repeating event: the series). */
export function useSaveEvent() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (v: { id?: string; body: EventInput }) =>
      v.id
        ? unwrap(await api.PUT('/api/calendar/events/{event_id}', { params: { path: { event_id: v.id } }, body: v.body }))
        : unwrap(await api.POST('/api/calendar/events', { body: v.body })),
    onSettled: refresh,
  })
}

/** Make a synced event an ordinary one (its source fields are cleared). */
export function useDetachEventSource() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.POST('/api/calendar/events/{event_id}/detach-source', { params: { path: { event_id: id } } })),
    onSettled: refresh,
  })
}

export function useDeleteEvent() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.DELETE('/api/calendar/events/{event_id}', { params: { path: { event_id: id } } })),
    onSettled: refresh,
  })
}

/** Change or cancel one occurrence of a repeating event. */
export function useChangeOccurrence() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (v: { eventId: string; originalStart: string; body: Partial<OccurrenceChange> }) =>
      unwrap(
        await api.PUT('/api/calendar/events/{event_id}/occurrences/{original_start}', {
          params: { path: { event_id: v.eventId, original_start: v.originalStart } },
          body: { cancelled: false, ...v.body },
        }),
      ),
    onSettled: refresh,
  })
}

// -- subscribed calendars and the published feed (spec 35) ---------------------------------

export type Subscription = Schemas['SubscriptionOut']
export type SubscriptionInput = Schemas['SubscriptionIn']
export type SubscriptionPatch = Schemas['SubscriptionPatch']
/** Under calendarKey: `calendar.changed` (a fetch that changed something) refreshes it. */
export const subscriptionsKey = [...calendarKey, 'subscriptions'] as const
export const feedKey = [...calendarKey, 'feed'] as const

export function useSubscriptions() {
  return useQuery({ queryKey: subscriptionsKey, queryFn: async () => unwrap(await api.GET('/api/calendar/subscriptions')) })
}

export function useAddSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: SubscriptionInput) => unwrap(await api.POST('/api/calendar/subscriptions', { body })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: subscriptionsKey }),
  })
}

export function useChangeSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: SubscriptionPatch }) =>
      unwrap(await api.PATCH('/api/calendar/subscriptions/{sub_id}', { params: { path: { sub_id: id } }, body })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: calendarKey }),
  })
}

export function useRefreshSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) =>
      unwrap(await api.POST('/api/calendar/subscriptions/{sub_id}/refresh', { params: { path: { sub_id: id } } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: subscriptionsKey }),
  })
}

export function useRemoveSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      await api.DELETE('/api/calendar/subscriptions/{sub_id}', { params: { path: { sub_id: id } } })
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: calendarKey }),
  })
}

export function useFeed() {
  return useQuery({ queryKey: feedKey, queryFn: async () => unwrap(await api.GET('/api/calendar/feed')) })
}

/** A new private address (the old one stops); its URL is shown only now. */
export function useNewFeed() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/calendar/feed')),
    onSuccess: (feed) => qc.setQueryData(feedKey, feed),
  })
}

export function useStopFeed() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      await api.DELETE('/api/calendar/feed')
    },
    onSuccess: () => qc.setQueryData(feedKey, { active: false, url: null }),
  })
}
