import type { ComponentType } from 'react'
import { ChatsPanel } from '@/features/chat/components/ChatsPanel'
import { pageAt, type PageId } from '@/features/settings/navigation'

/**
 * The places that have a context panel beside the rail, and what it shows (spec 28 §2).
 * Only Chats has one here: Documents, Code and Settings lay out their own list next to
 * their content already, in the same place; Tasks, Calendar, Home, the Inbox and the
 * rest have none.
 */
export const PLACE_PANELS: Partial<Record<PageId, ComponentType<{ className?: string }>>> = {
  chats: ChatsPanel,
}

/** The place an address belongs to: its page, with a new chat (`/`) part of Chats. */
export function placeAt(pathname: string): PageId | undefined {
  return pathname === '/' ? 'chats' : pageAt(pathname)
}

/** Whether the place has a context panel. */
export const hasPanel = (place: PageId | undefined): boolean => place !== undefined && place in PLACE_PANELS

/** All chats already fills the main column with a list. Keep the panel
 * available on demand, using the same drawer as a portrait tablet. */
export const panelBesidePage = (wide: boolean, pathname: string) => wide && pathname !== '/chats'
