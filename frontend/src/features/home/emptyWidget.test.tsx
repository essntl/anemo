import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { foldedNote, useEmptyNote } from './emptyWidget'
import { normalizeLayout } from './layout'
import { WidgetGrid } from './WidgetGrid'

/** A widget that is empty when told so, as Upcoming is with nothing in the next 7 days. */
function Probe({ empty }: { empty: boolean }) {
  useEmptyNote(empty ? 'Nothing in the next 7 days.' : null)
  return <p>{empty ? 'the empty card' : 'three events'}</p>
}

const layout = normalizeLayout([{ id: 'upcoming', w: 1, h: 1 }, { id: 'music', w: 1, h: 1 }])
  .map((w) => (['upcoming', 'music'].includes(w.id) ? w : { ...w, hidden: true }))

function renderGrid({ empty, editing = false }: { empty: boolean; editing?: boolean }) {
  const actions = { move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }
  return render(
    <MemoryRouter>
      <WidgetGrid layout={layout} editing={editing} actions={actions} shown={() => true}
        render={(w) => (w.id === 'upcoming' ? <Probe empty={empty} /> : <p>music</p>)} />
    </MemoryRouter>,
  )
}

const upcoming = () => document.querySelector<HTMLElement>('[data-widget="upcoming"]')!

describe('empty widgets on a phone', () => {
  it('folds an empty widget to one line that leads to its page', () => {
    renderGrid({ empty: true })
    const line = screen.getByTestId('folded-widget')
    expect(upcoming()).toContainElement(line)
    expect(line).toHaveTextContent('UpcomingNothing in the next 7 days.')
    expect(line).toHaveAttribute('href', '/calendar')
    // From md up only the line is hidden; on a phone only the widget's own body is.
    expect(line).toHaveClass('md:hidden')
    expect(screen.getByText('the empty card').parentElement).toHaveClass('max-md:hidden')
    // The other widget has nothing to say and stays as it is.
    expect(screen.getAllByTestId('folded-widget')).toHaveLength(1)
  })

  it('unfolds once there is something, and while the layout is edited', () => {
    const { rerender } = renderGrid({ empty: true })
    rerender(
      <MemoryRouter>
        <WidgetGrid layout={layout} editing={false} actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }} shown={() => true}
          render={(w) => (w.id === 'upcoming' ? <Probe empty={false} /> : <p>music</p>)} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('folded-widget')).toBeNull()
    expect(screen.getByText('three events').parentElement).not.toHaveClass('max-md:hidden')
  })

  it('shows the whole widget while editing', () => {
    renderGrid({ empty: true, editing: true })
    expect(screen.queryByTestId('folded-widget')).toBeNull()
    expect(foldedNote('Nothing.', true)).toBeNull()
    expect(foldedNote('Nothing.', false)).toBe('Nothing.')
    expect(foldedNote(null, false)).toBeNull()
  })

  it('lays widgets out one, two, then three wide (three from lg: a sideways tablet too)', () => {
    renderGrid({ empty: false })
    expect(screen.getByTestId('widget-grid')).toHaveClass('grid-cols-1', 'md:grid-cols-2', 'lg:grid-cols-3')
    expect(screen.getByTestId('widget-grid')).not.toHaveClass('xl:grid-cols-3')
  })

  it('does nothing outside Home', () => {
    render(<Probe empty />)
    expect(screen.getByText('the empty card')).toBeVisible()
  })
})
