import type { ReactNode } from 'react'
import { PAGE_INFO, type PageId } from '@/features/settings/navigation'
import { t } from '@/lib/i18n'
import { InboxBadge, MemoryBadge, RunsBadge } from './badges'

export interface PageEntry {
  to: string
  icon: ReactNode
  label: string
  /** The full name, when `label` is a short one. */
  title?: string
  /** A shorter name where room is tight (the rail, a phone tab), e.g. "Docs". */
  short?: string
  /** A count or dot for the page (renders nothing when there is nothing to show). */
  badge?: ReactNode
}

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
