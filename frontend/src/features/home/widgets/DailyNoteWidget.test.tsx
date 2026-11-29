import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stubMatchMedia } from '@/test/pluginFixtures'
import { moveNote, type NoteChange, parseNotes, removeNote } from '../dailyNote'
import { LONG_PRESS_MS, NoteList, PRESS_TOLERANCE_PX } from './DailyNoteWidget'

const content = '- [ ] Ask Marta\n- [x] Pick up the parcel\n- [ ] Pay the bill\n'
const notes = parseNotes(content)
/** What the last change (a function of the text) makes of the note. */
const applied = (apply: ReturnType<typeof vi.fn>) => (apply.mock.calls.at(-1)![0] as NoteChange)(content)

function renderList(phone: boolean) {
  const apply = vi.fn()
  render(<NoteList notes={notes} apply={apply} maxHeight={400} phone={phone} />)
  const row = (text: string) => screen.getAllByTestId('daily-note').find((r) => r.textContent?.includes(text))!
  return { apply, row }
}

beforeEach(() => {
  // A phone: ActionMenu opens as a sheet.
  stubMatchMedia(() => false)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('daily note lines on a phone', () => {
  it('show only the box and the text', () => {
    renderList(true)
    expect(screen.queryByRole('button', { name: /^Move “/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Delete “/ })).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
  })

  it('open their menu on a long press, which deletes and moves', () => {
    vi.useFakeTimers()
    const { apply, row } = renderList(true)
    fireEvent.pointerDown(row('Pay the bill'), { button: 0, clientX: 10, clientY: 10, pointerType: 'touch' })
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10))
    expect(row('Pay the bill')).toHaveAttribute('data-lifted', 'true')
    fireEvent.pointerUp(row('Pay the bill'), { clientX: 10, clientY: 10 })
    vi.useRealTimers()
    const menu = screen.getByRole('dialog', { name: 'Actions for “Pay the bill”' })
    // The last note: no "Move down".
    expect(within(menu).queryByRole('button', { name: 'Move down' })).toBeNull()
    fireEvent.click(within(menu).getByRole('button', { name: 'Delete' }))
    expect(applied(apply)).toBe(removeNote(2)(content))
  })

  it('treat a finger that moves before the press is long as a scroll', () => {
    vi.useFakeTimers()
    const { apply, row } = renderList(true)
    fireEvent.pointerDown(row('Ask Marta'), { button: 0, clientX: 10, clientY: 10, pointerType: 'touch' })
    fireEvent.pointerMove(row('Ask Marta'), { clientX: 10, clientY: 10 + PRESS_TOLERANCE_PX + 5 })
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS + 10))
    fireEvent.pointerUp(row('Ask Marta'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(row('Ask Marta')).not.toHaveAttribute('data-lifted')
    expect(apply).not.toHaveBeenCalled()
  })

  it('a short tap still edits the note, and the box still ticks it', () => {
    vi.useFakeTimers()
    const { apply, row } = renderList(true)
    const text = within(row('Ask Marta')).getByRole('button', { name: 'Ask Marta' })
    fireEvent.pointerDown(text, { button: 0, clientX: 10, clientY: 10, pointerType: 'touch' })
    fireEvent.pointerUp(text)
    fireEvent.click(text)
    expect(screen.getByRole('textbox', { name: 'Edit “Ask Marta”' })).toBeInTheDocument()
    fireEvent.click(within(row('Pay the bill')).getByRole('checkbox'))
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('have a "⋯" menu for a keyboard or a screen reader', () => {
    const { apply } = renderList(true)
    fireEvent.click(screen.getByRole('button', { name: 'Actions for “Ask Marta”' }))
    const menu = screen.getByRole('dialog', { name: 'Actions for “Ask Marta”' })
    // The first note: no "Move up".
    expect(within(menu).queryByRole('button', { name: 'Move up' })).toBeNull()
    fireEvent.click(within(menu).getByRole('button', { name: 'Move down' }))
    expect(applied(apply)).toBe(moveNote(0, 1, 3)!(content))
  })
})

describe('daily note lines on wider screens', () => {
  it('keep the grip and the delete button', () => {
    const { apply } = renderList(false)
    expect(screen.getByRole('button', { name: 'Move “Ask Marta”' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Actions for “Ask Marta”' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete “Ask Marta”' }))
    expect(applied(apply)).toBe(removeNote(0)(content))
  })
})
