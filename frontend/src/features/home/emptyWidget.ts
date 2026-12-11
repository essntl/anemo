/**
 * The standard grid folds empty widgets into shortcuts. Editing keeps the full
 * frame so it can be moved or resized. The free grid preserves its saved positions.
 *
 * The widget calls `useEmptyNote(note)` with its empty-state text while it is empty (and
 * has loaded), null otherwise; its frame on Home listens (EmptyNoteContext). Anywhere
 * else (a test, a plugin preview) nothing listens and nothing happens.
 */
import { createContext, useContext, useLayoutEffect } from 'react'

export type ReportEmpty = (note: string | null) => void

export const EmptyNoteContext = createContext<ReportEmpty | null>(null)

export function useEmptyNote(note: string | null): void {
  const report = useContext(EmptyNoteContext)
  useLayoutEffect(() => {
    report?.(note)
  }, [report, note])
  // Leaving (hidden, or another project): no longer empty.
  useLayoutEffect(() => () => report?.(null), [report])
}

/** Editing exposes the entire widget. */
export function foldedNote(note: string | null, editing: boolean): string | null {
  return editing ? null : note
}
