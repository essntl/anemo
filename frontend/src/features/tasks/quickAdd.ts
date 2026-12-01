/**
 * What the one-line "Add a task" box understands at the END of what was typed:
 * a day (today, tomorrow, a weekday, "next week"), a priority (!low, !medium, !high)
 * and tags (#errands). They are taken off the title; anything earlier in the text is
 * left alone, so "Read Friday Night Lights" stays a title.
 *
 *   parseQuickAdd('Call the bank fri !high')  →  title "Call the bank", due Friday, High
 */
import { parseCapture } from '@/features/capture/parse'
import { today } from './dates'

export interface QuickTask {
  title: string
  due_date: string | null
  /** 0 none, 1 low, 2 medium, 3 high (as in PRIORITY_LABELS). */
  priority: number
  tags: string[]
}

/** The same reading as Capture (features/capture/parse.ts), for a task's four fields. */
export function parseQuickAdd(text: string, now = today()): QuickTask {
  const c = parseCapture(text, now)
  return { title: c.title, due_date: c.date, priority: c.priority, tags: c.tags }
}
