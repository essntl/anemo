import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePalette } from '@/features/search/paletteStore'
import { DEFAULT_NAVIGATION, type Navigation } from '@/features/settings/navigation'

// The parts of the rail this test is not about.
const logout = vi.fn()
vi.mock('@/features/auth/api', () => ({ useLogout: () => ({ mutate: logout }) }))
vi.mock('@/features/profile/Avatar', () => ({ Avatar: () => null }))
vi.mock('./badges', () => ({ InboxBadge: () => <span data-testid="inbox-badge">3</span>, RunsBadge: () => null, MemoryBadge: () => null }))
vi.mock('./Launcher', () => ({ PAGE_DRAG_TYPE: 'application/x-anemo-page', LauncherContent: () => <div data-testid="launcher" /> }))
let navigation: Navigation = DEFAULT_NAVIGATION
const save = vi.fn()
vi.mock('@/features/settings/api', () => ({ useSettings: () => ({ data: { navigation } }), useSaveSection: () => ({ mutate: save }) }))

const { Rail } = await import('./Rail')
const { useSidebar } = await import('./sidebarStore')

/** A window this wide (the rail asks whether a panel fits beside the page). */
function windowOf(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  })
}

const show = (at = '/home') => render(<MemoryRouter initialEntries={[at]}><Rail /></MemoryRouter>)
const places = () => within(screen.getByRole('navigation', { name: 'Places' }))
const labels = () => places().getAllByRole('link').map((a) => a.textContent)

beforeEach(() => {
  navigation = DEFAULT_NAVIGATION
  save.mockClear()
  usePalette.setState({ open: false, query: '' })
  useSidebar.setState({ collapsed: false, drawer: false, compactRail: false })
  windowOf(1440)
})
afterEach(() => vi.unstubAllGlobals())

describe('the rail', () => {
  it('lists pinned places in order, followed by the current page when unpinned', () => {
    show()
    expect(labels()).toEqual(['Home', '3Inbox', 'Chats', 'Tasks', 'Docs', 'Code'])
    // A short name where room is tight; the full one is its tooltip.
    expect(places().getByRole('link', { name: /Docs/ })).toHaveAttribute('title', 'Documents')
    navigation = { ...DEFAULT_NAVIGATION, pinned: ['tasks', 'chats', 'music'], more: [] }
    show()
    expect(within(screen.getAllByRole('navigation', { name: 'Places' })[1]).getAllByRole('link').map((a) => a.textContent)).toEqual(['Tasks', 'Chats', 'Music', 'Home'])
  })

  it('opens Settings directly from the expanded rail', async () => {
    function Path() {
      return <output>{useLocation().pathname}</output>
    }
    render(<MemoryRouter><Rail /><Path /></MemoryRouter>)
    await userEvent.click(places().getByRole('button', { name: 'Settings' }))
    expect(screen.getByRole('status')).toHaveTextContent('/settings')
  })

  it('carries the Inbox count', () => {
    show()
    expect(within(places().getByRole('link', { name: /Inbox/ })).getByTestId('inbox-badge')).toHaveTextContent('3')
  })

  it.each([
    ['/tasks', 'Tasks'],
    ['/tasks?task=1', 'Tasks'],
    ['/documents/abc', 'Docs'],
    ['/c/123', 'Chats'],
    ['/', 'Chats'],
    ['/chats', 'Chats'],
  ])('at %s marks %s as the place you are on', (at, place) => {
    show(at)
    const current = places().getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page')
    expect(current.map((a) => a.textContent)).toEqual([place])
  })

  it('remembers a compact rail across mounts on wide displays', async () => {
    const view = show()
    await userEvent.click(places().getByRole('button', { name: 'Collapse navigation' }))
    view.unmount()
    show()
    await userEvent.click(places().getByRole('button', { name: 'Expand navigation' }))
    expect(places().getByRole('button', { name: 'Collapse navigation' })).toBeVisible()
  })

  it('shows the current unpinned page without changing the pinned list', () => {
    show('/calendar')
    expect(places().getByRole('link', { name: 'Calendar' })).toHaveAttribute('aria-current', 'page')
    expect(navigation.pinned).not.toContain('calendar')
    expect(save).not.toHaveBeenCalled()
  })

  it('All opens the launcher', async () => {
    show()
    expect(screen.queryByTestId('launcher')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'All pages' }))
    expect(screen.getByTestId('launcher')).toBeInTheDocument()
  })

  it('Search opens the search box, with the shortcut in its tooltip', async () => {
    show()
    const search = screen.getByRole('button', { name: 'Search' })
    expect(search).toHaveAttribute('title', 'Search (Ctrl+K)')
    await userEvent.click(search)
    expect(usePalette.getState().open).toBe(true)
  })

  it('the avatar opens Profile, Settings and Sign out', async () => {
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Account' }))
    const menu = screen.getByRole('menu', { name: 'Account' })
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['Profile', 'Settings', 'Sign out'])
    expect(within(menu).getByRole('menuitem', { name: 'Profile' })).toHaveAttribute('href', '/profile')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    expect(logout).toHaveBeenCalled()
  })

  it('tapping Chats again on a tablet upright opens the Chats panel as a drawer', async () => {
    windowOf(820)
    show('/c/1')
    await userEvent.click(places().getByRole('link', { name: 'Chats' }))
    expect(useSidebar.getState().drawer).toBe(true)
  })

  it('tapping Chats again on a wide screen brings the hidden panel back', async () => {
    useSidebar.setState({ collapsed: true })
    show('/c/1')
    await userEvent.click(places().getByRole('link', { name: 'Chats' }))
    expect(useSidebar.getState().collapsed).toBe(false)
  })

  it('a place without a panel just opens', async () => {
    windowOf(820)
    show('/tasks')
    await userEvent.click(places().getByRole('link', { name: 'Tasks' }))
    expect(useSidebar.getState().drawer).toBe(false)
  })

  it('pins a page dropped on it from the launcher', () => {
    show()
    const rail = screen.getByRole('navigation', { name: 'Places' })
    const dataTransfer = { types: ['application/x-anemo-page'], getData: () => 'music', dropEffect: 'none' }
    fireEvent.dragOver(rail, { dataTransfer })
    expect(rail).toHaveAttribute('data-dropping', 'true')
    fireEvent.drop(rail, { dataTransfer })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0].pinned).toEqual([...DEFAULT_NAVIGATION.pinned, 'music'])
    expect(save.mock.calls[0][0].more).not.toContain('music')
    // A page already there, or anything else dragged in, changes nothing.
    fireEvent.drop(rail, { dataTransfer: { ...dataTransfer, getData: () => 'tasks' } })
    fireEvent.drop(rail, { dataTransfer: { types: ['text/plain'], getData: () => 'music' } })
    expect(save).toHaveBeenCalledTimes(1)
  })
})
