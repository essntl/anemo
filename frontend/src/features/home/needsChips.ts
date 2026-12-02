/**
 * "Needs you" on a phone: one chip per kind of thing ("3 overdue", "9 memories",
 * "Updated") instead of a row each. A chip's number is what it stands for (nine memory
 * suggestions, not one row about them), so the chips carry the counts and the widget
 * needs no badge of its own.
 */
import { plural, t } from '@/lib/i18n'
import type { NeedsRow } from './useNeedsYou'

export interface NeedsChip {
  kind: NeedsRow['kind']
  /** How many things it stands for (the rows' counts added up). */
  count: number
  label: string
  /** Where they are handled: the row's own place, or the Inbox when there are several. */
  to: string
}

/** The order of the chips: decisions first, then reminders. */
const ORDER: readonly NeedsRow['kind'][] = ['approval', 'question', 'review', 'automation', 'signal', 'overdue', 'memory', 'update']

/** What a row stands for: a row about "9 memory suggestions" is nine. */
export const rowCount = (row: NeedsRow) => row.count ?? 1

function label(kind: NeedsRow['kind'], count: number, rows: NeedsRow[]): string {
  switch (kind) {
    case 'approval': return t('{n} to approve', { n: count })
    case 'question': return plural(count, '{n} question', '{n} questions')
    case 'review': return t('{n} to review', { n: count })
    case 'automation': return t('{n} failed', { n: count })
    case 'overdue': return t('{n} overdue', { n: count })
    case 'memory': return plural(count, '{n} memory', '{n} memories')
    // After an update, what's new; before one, that there is one.
    case 'update': return rows.some((r) => r.key === 'whats-new') ? t('Updated') : t('Update available')
    // Deadlines at risk, follow-ups, clashes… (the attention feed).
    case 'signal': return t('{n} to look at', { n: count })
  }
}

export function needsChips(rows: readonly NeedsRow[]): NeedsChip[] {
  return ORDER.flatMap((kind) => {
    const of = rows.filter((r) => r.kind === kind)
    if (of.length === 0) return []
    const count = of.reduce((sum, r) => sum + rowCount(r), 0)
    return [{ kind, count, label: label(kind, count, of), to: of.length === 1 ? of[0].to : '/notifications' }]
  })
}
