import { describe, expect, it } from 'vitest'
import { needsChips, rowCount } from './needsChips'
import type { NeedsRow } from './useNeedsYou'

const row = (r: Partial<NeedsRow> & Pick<NeedsRow, 'key' | 'kind'>): NeedsRow => ({ title: r.key, to: `/${r.key}`, ...r })

describe('Needs you chips (phone)', () => {
  // What Artem's phone showed: a badge of 3 over "9 memory suggestions".
  const artem = [
    row({ key: 'memory', kind: 'memory', count: 9, to: '/memory?tab=pending' }),
    row({ key: 'overdue', kind: 'overdue', count: 3, to: '/tasks?due=overdue' }),
    row({ key: 'whats-new', kind: 'update', to: '/settings/advanced' }),
  ]

  it('gives each kind one chip whose number is what it stands for', () => {
    expect(needsChips(artem).map((c) => [c.label, c.count, c.to])).toEqual([
      ['3 overdue', 3, '/tasks?due=overdue'],
      ['9 memories', 9, '/memory?tab=pending'],
      ['Updated', 1, '/settings/advanced'],
    ])
  })

  it('counts things, not rows: the chips add up to every row’s count', () => {
    const chips = needsChips(artem)
    const total = chips.reduce((sum, c) => sum + c.count, 0)
    expect(total).toBe(artem.reduce((sum, r) => sum + rowCount(r), 0))
    expect(total).toBe(13)
    // A row without a count is one thing.
    expect(rowCount(row({ key: 'a-1', kind: 'approval' }))).toBe(1)
  })

  it('groups several rows of a kind and sends them to the Inbox', () => {
    const chips = needsChips([
      row({ key: 'a-1', kind: 'approval', to: '/c/1' }),
      row({ key: 'a-2', kind: 'approval', to: '/c/2' }),
      row({ key: 'q-1', kind: 'question', to: '/c/3' }),
      row({ key: 'f-1', kind: 'automation' }),
    ])
    expect(chips.map((c) => [c.kind, c.label, c.to])).toEqual([
      ['approval', '2 to approve', '/notifications'],
      ['question', '1 question', '/c/3'],
      ['automation', '1 failed', '/f-1'],
    ])
  })

  it('says whether Anemo was updated or an update is waiting', () => {
    expect(needsChips([row({ key: 'update', kind: 'update' })])[0].label).toBe('Update available')
    expect(needsChips([row({ key: 'memory', kind: 'memory', count: 1 })])[0].label).toBe('1 memory')
  })

  it('has no chips when nothing needs you', () => {
    expect(needsChips([])).toEqual([])
  })
})
