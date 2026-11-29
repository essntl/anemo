import type { ReactNode } from 'react'
import { PAGE_INFO, type PageId, useNavigation } from '@/features/settings/navigation'
import { t } from '@/lib/i18n'
import { InboxBadge, MemoryBadge, RunsBadge } from './badges'
import type { PageEntry } from './PagesFolder'

/** The counts some pages carry. */
const BADGES: Partial<Record<PageId, ReactNode>> = {
  notifications: <InboxBadge />,
  runs: <RunsBadge />,
  memory: <MemoryBadge />,
}

/** A page as the menus show it: its address, icon, name and count. */
export function pageEntry(id: PageId): PageEntry {
  const { to, icon: Icon, label, title, short } = PAGE_INFO[id]
  return { to, icon: <Icon />, label: t(label), title: title && t(title), short: short && t(short), badge: BADGES[id] }
}

/**
 * The pages always in the sidebar's list, and the ones behind "More" (desktop), as
 * chosen in Settings > Pages; pages that are turned off are in neither. A phone shows
 * all of them in its Pages card.
 */
export function usePages(): { pinned: PageEntry[]; more: PageEntry[] } {
  const navigation = useNavigation()
  return { pinned: navigation.pinned.map(pageEntry), more: navigation.more.map(pageEntry) }
}
