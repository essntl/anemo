import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Pencil, Trash2 } from 'lucide-react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Button } from './Button'
import { PageBody } from './PageBody'
import { PageHeader } from './PageHeader'
import { ScopeChipContext } from './pageChips'
import { getColumn, topBarEnd, topBarStart } from './topBarSlots'

vi.mock('@/hooks/useMediaQuery', () => ({ DESKTOP: '(min-width: 768px)', useMediaQuery: () => true }))

/** The app's top bar: the two parts a page header draws into. */
function Bar() {
  return (
    <header data-testid="bar">
      <div data-testid="start" ref={topBarStart} />
      <div data-testid="end" ref={topBarEnd} />
    </header>
  )
}

afterEach(() => {
  topBarStart(null)
  topBarEnd(null)
})

describe('PageHeader', () => {
  it('puts the title, the count, the one primary button and the ⋯ in the top bar, and the chips in the page', async () => {
    const onTrash = vi.fn()
    render(
      <>
        <Bar />
        <main data-testid="page">
          <PageHeader title="Tasks" count="13 open"
            primary={<Button variant="primary">New task</Button>}
            menu={[{ label: 'Trash', icon: <Trash2 />, onSelect: onTrash }, { label: 'Rename', icon: <Pencil /> }]}
            chips={<button type="button">Any tag</button>} />
        </main>
      </>,
    )
    const start = screen.getByTestId('start')
    const end = screen.getByTestId('end')
    // Two lines at most, and a word is never broken in the middle ("Task / s" beside the
    // Island): it is cut instead, which the Island measures and makes room for.
    expect(within(start).getByRole('heading', { level: 1, name: 'Tasks' })).toHaveClass('line-clamp-2', 'wrap-normal')
    expect(within(start).getByText('13 open')).toHaveClass('text-muted')
    expect(within(end).getByRole('button', { name: 'New task' })).toBeInTheDocument()
    // Everything else is one ⋯ button, after the primary one.
    const more = within(end).getByRole('button', { name: 'Page actions' })
    expect(within(end).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['New task', 'Page actions'])
    // The chips are a row in the page, not in the bar.
    const chips = within(screen.getByTestId('page')).getByRole('group', { name: 'Filters' })
    expect(within(chips).getByRole('button', { name: 'Any tag' })).toBeInTheDocument()
    expect(within(screen.getByTestId('bar')).queryByRole('group')).toBeNull()

    await userEvent.click(more)
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }))
    expect(onTrash).toHaveBeenCalledOnce()
  })

  it('has no ⋯ without actions and no chips row without chips', () => {
    render(<><Bar /><main data-testid="page"><PageHeader title="Runs" menu={[]} /></main></>)
    expect(screen.queryByRole('button', { name: 'Page actions' })).toBeNull()
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull()
  })

  it('puts the project chip first in the chips row on a page that filters by project', () => {
    render(
      <ScopeChipContext.Provider value={<button type="button">Showing All projects</button>}>
        <Bar />
        <main data-testid="page">
          <PageHeader title="Calendar" chips={<button type="button">Month</button>} />
        </main>
      </ScopeChipContext.Provider>,
    )
    const chips = screen.getByRole('group', { name: 'Filters' })
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['Showing All projects', 'Month'])
  })

  it('shows the project chip alone when the page has no chips of its own', () => {
    render(
      <ScopeChipContext.Provider value={<button type="button">Showing Uncategorized</button>}>
        <PageHeader title="Files" />
      </ScopeChipContext.Provider>,
    )
    expect(within(screen.getByRole('group', { name: 'Filters' })).getByRole('button', { name: 'Showing Uncategorized' })).toBeInTheDocument()
  })

  it('keeps the old API: `detail` is the count and children are buttons at the right', () => {
    render(<><Bar /><PageHeader title="Plugin" detail="by Someone"><button type="button">Refresh</button></PageHeader></>)
    expect(within(screen.getByTestId('start')).getByText('by Someone')).toBeInTheDocument()
    expect(within(screen.getByTestId('end')).getByRole('button', { name: 'Refresh' })).toBeInTheDocument()
  })

  it('without a top bar (or inline) shows it all in place, chips under the title', () => {
    render(
      <PageHeader title="Automations" count="3" primary={<Button>New</Button>} menu={[{ label: 'Export', icon: <Pencil /> }, { label: 'Import', icon: <Pencil /> }]}
        chips={<button type="button">Scripts</button>} />,
    )
    const heading = screen.getByRole('heading', { level: 1, name: 'Automations' })
    const row = heading.parentElement!
    expect(within(row).getByRole('button', { name: 'New' })).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: 'Page actions' })).toBeInTheDocument()
    expect(row.nextElementSibling).toBe(screen.getByRole('group', { name: 'Filters' }))
  })
})

describe('PageHeader with a single secondary action (spec 30)', () => {
  it('shows it as a button of its own, not a "⋯" that holds one item', async () => {
    const onSelect = vi.fn()
    render(<PageHeader title="Tasks" menu={[{ label: 'Trash', icon: <Pencil />, onSelect }]} />)
    expect(screen.queryByRole('button', { name: 'Page actions' })).not.toBeInTheDocument()
    const trash = screen.getByRole('button', { name: 'Trash' })
    expect(trash).toHaveAttribute('title', 'Trash')
    await userEvent.click(trash)
    expect(onSelect).toHaveBeenCalledOnce()
  })

  it('keeps an on/off action pressed or not', () => {
    render(<PageHeader title="Code" menu={[{ label: 'Full width', icon: <Pencil />, checked: true }]} />)
    expect(screen.getByRole('button', { name: 'Full width' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('PageBody', () => {
  it('is the centred 960px content column and tells the top bar so', () => {
    const { unmount } = render(<PageBody>text</PageBody>)
    const body = screen.getByText('text')
    expect(body).toHaveClass('mx-auto', 'box-content', 'max-w-content')
    expect(body).not.toHaveClass('max-w-none')
    expect(getColumn()).toBe('content')
    unmount()
    expect(getColumn()).toBeNull()
  })

  it('is the 760px chat column with width="chat"', () => {
    render(<PageBody width="chat">chat</PageBody>)
    expect(screen.getByText('chat')).toHaveClass('max-w-chat')
    expect(getColumn()).toBe('chat')
  })

  it('uses the whole width when the page is full width, and the top bar stops lining up', () => {
    const { rerender } = render(<PageBody full={false}>page</PageBody>)
    expect(getColumn()).toBe('content')
    rerender(<PageBody full>page</PageBody>)
    const body = screen.getByText('page')
    expect(body).toHaveClass('max-w-none')
    expect(body).not.toHaveClass('max-w-content')
    expect(getColumn()).toBeNull()
    act(() => rerender(<PageBody full={false}>page</PageBody>))
    expect(getColumn()).toBe('content')
  })
})
