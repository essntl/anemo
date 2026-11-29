import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipHost, iconOnlyLabel } from './TooltipHost'

// jsdom has no PointerEvent: a mouse event that says which kind of pointer it was.
beforeAll(() => {
  if (!('PointerEvent' in window)) {
    class PointerEvent extends MouseEvent {
      pointerType: string
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init)
        this.pointerType = init.pointerType ?? 'mouse'
      }
    }
    vi.stubGlobal('PointerEvent', PointerEvent)
  }
})

function page() {
  render(
    <>
      <TooltipHost />
      <button type="button" aria-label="Full width"><svg /></button>
      <button type="button" title="Move to trash"><svg /></button>
      <button type="button" aria-label="New task"><svg /> New task</button>
      <button type="button" aria-label="Search"><svg /><span className="sr-only">Search</span></button>
    </>,
  )
}

const hover = (name: string, pointerType = 'mouse') =>
  fireEvent.pointerOver(screen.getByRole('button', { name }), { pointerType, bubbles: true })

describe('tooltips for icon-only buttons', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('knows an icon-only control by its missing visible text', () => {
    const icon = document.createElement('button')
    icon.setAttribute('aria-label', 'Delete')
    icon.innerHTML = '<svg></svg><span class="sr-only">Delete</span>'
    expect(iconOnlyLabel(icon)).toBe('Delete')
    const text = document.createElement('button')
    text.setAttribute('aria-label', 'Add')
    text.textContent = 'Add'
    expect(iconOnlyLabel(text)).toBeNull()
  })

  it('names an icon button after a moment of hovering, and goes when the mouse leaves', () => {
    page()
    hover('Full width')
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => void vi.advanceTimersByTime(500))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Full width')
    fireEvent.pointerOut(screen.getByRole('button', { name: 'Full width' }), { relatedTarget: document.body })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('uses the title, without the browser showing it as well', () => {
    page()
    hover('Move to trash')
    act(() => void vi.advanceTimersByTime(500))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Move to trash')
    expect(screen.getByRole('button', { name: 'Move to trash' })).not.toHaveAttribute('title')
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByRole('button', { name: 'Move to trash' })).toHaveAttribute('title', 'Move to trash')
  })

  it('nothing for a button with text, or on a touch screen', () => {
    page()
    hover('New task')
    act(() => void vi.advanceTimersByTime(500))
    expect(screen.queryByRole('tooltip')).toBeNull()
    hover('Search', 'touch')
    act(() => void vi.advanceTimersByTime(500))
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
