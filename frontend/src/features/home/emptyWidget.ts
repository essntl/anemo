/**
 * A widget with nothing to show says so, and a phone folds it to one line ("Upcoming ·
 * Nothing in the next 7 days.") instead of a card of empty space. Wider screens keep the
 * whole widget (WidgetGrid hides the line from `md` up), and so does editing the layout.
 *
 * The widget calls `useEmptyNote(note)` with its empty-state text while it is empty (and
 * has loaded), null otherwise; its frame on Home listens (EmptyNoteContext). Anywhere
 * else (a test, a plugin preview) nothing listens and nothing happens.
 */
import { createContext, useContext, useEffect } from 'react'

export type ReportEmpty = (note: string | null) => void

export const EmptyNoteContext = createContext<ReportEmpty | null>(null)

export function useEmptyNote(note: string | null): void {
  const report = useContext(EmptyNoteContext)
  useEffect(() => {
    report?.(note)
  }, [report, note])
  // Leaving (hidden, or another project): no longer empty.
  useEffect(() => () => report?.(null), [report])
}

/** The line a phone shows instead of the widget, if it shows one: only while not editing. */
export function foldedNote(note: string | null, editing: boolean): string | null {
  return editing ? null : note
}
