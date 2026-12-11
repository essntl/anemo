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

describe('empty widgets in the standard grid', () => {
  it('folds an empty widget to one line that leads to its page', () => {
    renderGrid({ empty: true })
    const line = screen.getByTestId('folded-widget')
    expect(upcoming()).toContainElement(line)
    expect(line).toHaveTextContent('UpcomingNothing in the next 7 days.')
    expect(line).toHaveAttribute('href', '/calendar')
    // Both desktop and mobile expose the compact link while data is empty.
    expect(line).not.toHaveClass('md:hidden')
    expect(screen.getByText('the empty card').parentElement).toHaveClass('hidden')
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
    expect(screen.getByText('three events').parentElement).not.toHaveClass('hidden')
  })

  it('groups desktop shortcuts after active cards, then restores the saved order in the editor', () => {
    const grid = renderGrid({ empty: true })
    const order = () => Array.from(document.querySelectorAll<HTMLElement>('[data-widget]'), (el) => el.dataset.widget)
    expect(order()).toEqual(['music', 'upcoming'])
    expect(screen.getByTestId('widget-grid')).toHaveClass('home-adaptive')
    grid.unmount()
    renderGrid({ empty: true, editing: true })
    expect(order()).toEqual(['upcoming', 'music'])
    expect(screen.getByTestId('widget-grid')).not.toHaveClass('home-adaptive')
  })

  it('keeps task and chat entry available on a phone without expanding a widget', () => {
    const items = normalizeLayout([{ id: 'tasks' }, { id: 'ask' }]).filter((w) => w.id === 'ask' || w.id === 'tasks')
    render(
      <MemoryRouter>
        <WidgetGrid layout={items} editing={false} phone actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }} shown={() => true}
          render={(w) => <input aria-label={w.id} />} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('compact-widget')).toBeNull()
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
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

  it('fills space before a full-width board even without empty shortcuts', () => {
    const items = normalizeLayout([{ id: 'continue' }, { id: 'board', w: 3, h: 2 }]).slice(0, 2)
    render(
      <WidgetGrid layout={items} editing={false} actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }}
        shown={() => true} render={(w) => <span>{w.id}</span>} />,
    )
    expect(screen.getByTestId('widget-grid')).toHaveClass('home-adaptive')
    expect(screen.getByTestId('widget-grid').children).toHaveLength(2)
  })

  it('does nothing outside Home', () => {
    render(<Probe empty />)
    expect(screen.getByText('the empty card')).toBeVisible()
  })
})
