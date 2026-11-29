import { useEffect } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** What can be in Recent: the things the launcher (rail's All, a phone's More) offers to reopen. */
export type RecentKind = 'chat' | 'document' | 'code' | 'task'

export interface RecentItem {
  kind: RecentKind
  id: string
  title: string
  /** Where it opens. */
  to: string
  /** When it was opened last (ms since 1970). */
  at: number
}

/** How many are remembered (the launcher shows the first four). */
export const RECENT_LIMIT = 8

interface RecentState {
  items: RecentItem[]
  /** Puts an item first (once: opening it again moves it up and takes the new title). */
  record: (item: Omit<RecentItem, 'at'>, at?: number) => void
  /** Drops an item, e.g. one that was deleted. */
  forget: (kind: RecentKind, id: string) => void
}

/**
 * The last things opened, of any kind: chats, documents, Claude Code jobs and tasks.
 * Remembered on this device (`anemo.recent`); the launcher shows them under Recent.
 */
export const useRecent = create<RecentState>()(
  persist(
    (set) => ({
      items: [],
      record: (item, at = Date.now()) =>
        set((s) => ({
          items: [{ ...item, at }, ...s.items.filter((other) => other.kind !== item.kind || other.id !== item.id)].slice(0, RECENT_LIMIT),
        })),
      forget: (kind, id) => set((s) => ({ items: s.items.filter((other) => other.kind !== kind || other.id !== id) })),
    }),
    { name: 'anemo.recent', version: 1 },
  ),
)

/**
 * Notes that an item is open, once it is known (its title loaded). Changes of the title
 * while it stays open are noted too.
 *
 *   useRecordRecent(doc && { kind: 'document', id: doc.id, title: doc.title, to: `/documents/${doc.id}` })
 */
export function useRecordRecent(item: Omit<RecentItem, 'at'> | null | undefined | false) {
  const { kind, id, title, to } = item || {}
  useEffect(() => {
    if (kind && id && title && to) useRecent.getState().record({ kind, id, title, to })
  }, [kind, id, title, to])
}
