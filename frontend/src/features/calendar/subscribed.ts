import { isSynced, type Synced } from '@/features/provenance/labels'

/** The source of the events mirrored from a subscribed calendar (spec 35; backend
 *  calendar/service.SUBSCRIPTION_SOURCE). */
export const SUBSCRIPTION_SOURCE = 'calendar-sub'

export const isSubscribed = (item: Synced): boolean => item.source === SUBSCRIPTION_SOURCE

/** A synced event shows where it comes from; a subscribed calendar's events don't: they have
 *  their calendar's colour, and the badge would only say "calendar-sub" over the title. */
export const showsSource = (item: Synced): boolean => isSynced(item) && !isSubscribed(item)
