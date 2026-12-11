import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePalette } from '@/features/search/paletteStore'
import { DEFAULT_NAVIGATION, movePage, type Navigation } from '@/features/settings/navigation'
import { useRecent } from './recentStore'

let navigation: Navigation = DEFAULT_NAVIGATION
vi.mock('@/features/settings/api', () => ({ useSettings: () => ({ data: { navigation } }) }))
vi.mock('./badges', () => ({ InboxBadge: () => null, RunsBadge: () => null, MemoryBadge: () => <span>2</span> }))
vi.mock('@/features/plugins/slotData', () => ({
  usePluginUis: () => [{ plugin: 'gitgraph', id: 'main', slot: 'page', title: 'Git graph', plugin_name: 'Git graph', icon: null, icon_url: null }],
  pluginPageLink: (plugin: string, id: string) => `/plugins/${plugin}/${id}`,
}))
vi.mock('@/features/plugins/PluginIcon', () => ({ NamedIcon: () => null, PluginIcon: () => null }))
vi.mock('@/features/views/api', () => ({ useViews: () => ({ data: [{ id: 'v1', name: 'Reading list', project_id: null, pinned: false, sort_order: 0 }] }) }))
vi.mock('@/features/tasks/api', () => ({ useProjects: () => ({ data: [] }) }))

const { LauncherContent } = await import('./Launcher')

const show = (props: { onNavigate?: () => void; narrow?: boolean } = {}) =>
  render(<MemoryRouter><LauncherContent {...props} /></MemoryRouter>)
// The tiles (Edit tabs, a link of the heading, has no title).
const tiles = (group: string) => within(screen.getByRole('region', { name: group })).getAllByRole('link').filter((a) => a.hasAttribute('title'))
const names = (group: string) => tiles(group).map((a) => a.getAttribute('title'))

beforeEach(() => {
  navigation = DEFAULT_NAVIGATION
  localStorage.clear()
  useRecent.setState({ items: [] })
  usePalette.setState({ open: false, query: '' })
})

describe('the launcher', () => {
  it('shows the pages as tiles in the groups of the spec, then plugins and views', () => {
    show()
    expect(names('Work')).toEqual(['Tasks', 'Calendar', 'Documents', 'Files', 'Projects'])
    expect(names('Agents')).toEqual(['Code', 'Automations', 'Runs', 'Profiles & Skills', 'Memory', 'Activity'])
    expect(names('You')).toEqual(['Focus', 'Music', 'Profile', 'Devices', 'Settings'])
    expect(names('Plugins')).toEqual(['Git graph'])
    expect(names('Views')).toEqual(['Reading list'])
    expect(tiles('You').at(-1)).toHaveAttribute('href', '/settings')
    expect(tiles('You')[3]).toHaveAttribute('href', '/settings/devices')
  })

  it('links directly to navigation preferences and closes the launcher', async () => {
    const onNavigate = vi.fn()
    show({ onNavigate })
    const edit = screen.getByRole('link', { name: 'Customize pages' })
    expect(edit).toHaveAttribute('href', '/settings/pages')
    await userEvent.click(edit)
    expect(onNavigate).toHaveBeenCalledOnce()
  })

  it('marks the pages on the rail with a pin', () => {
    show()
    const pinned = screen.getAllByRole('link').filter((a) => a.dataset.pinned).map((a) => a.getAttribute('title'))
    expect(pinned).toEqual(['Tasks', 'Documents', 'Code'])
    expect(within(tiles('Work')[0]).getByLabelText('On the rail')).toBeInTheDocument()
    expect(within(tiles('Work')[3]).queryByLabelText('On the rail')).toBeNull()
  })

  it('shows the G letter of a tile, and a page count', () => {
    show()
    expect(tiles('Work')[0]).toHaveTextContent('g t')
    expect(tiles('Agents')[0]).toHaveTextContent('g k')
    expect(tiles('You').at(-1)).toHaveTextContent('g s')
    expect(within(tiles('Agents')[4]).getByText('2')).toBeInTheDocument()
  })

  it('leaves out pages that are off, and gives a page of no group that is off the rail a tile', () => {
    navigation = movePage(movePage(DEFAULT_NAVIGATION, 'music', 'off'), 'notifications', 'more')
    navigation = movePage(navigation, 'focus', 'off')
    show()
    // Profile stays: it is where your name and picture are, whatever is switched off.
    expect(names('You')).toEqual(['Profile', 'Devices', 'Settings'])
    expect(names('Work')[0]).toBe('Inbox')
  })

  it('lists the last four things opened under Recent', async () => {
    const onNavigate = vi.fn()
    const { record } = useRecent.getState()
    record({ kind: 'task', id: 't1', title: 'Old task', to: '/tasks?task=t1' }, 1)
    record({ kind: 'chat', id: 'c1', title: 'Side hustle pricing', to: '/c/c1' }, 2)
    record({ kind: 'code', id: 'j1', title: 'Token costs round', to: '/code/j1' }, 3)
    record({ kind: 'document', id: 'd1', title: 'Anemo build queue', to: '/documents/d1' }, 4)
    record({ kind: 'task', id: 't2', title: 'Review PR', to: '/tasks?task=t2' }, 5)
    show({ onNavigate })
    const recent = within(screen.getByRole('region', { name: 'Recent' })).getAllByRole('link')
    expect(recent.map((a) => a.textContent)).toEqual(['TaskReview PR', 'DocumentAnemo build queue', 'Code jobToken costs round', 'ChatSide hustle pricing'])
    expect(recent[3]).toHaveAttribute('href', '/c/c1')
    await userEvent.click(recent[3])
    expect(onNavigate).toHaveBeenCalled()
  })

  it('has no Recent before anything was opened', () => {
    show()
    expect(screen.queryByRole('region', { name: 'Recent' })).toBeNull()
  })

  it('hands what is typed over to the search box', async () => {
    const onNavigate = vi.fn()
    show({ onNavigate })
    await userEvent.type(screen.getByRole('textbox', { name: 'Search' }), 'r')
    expect(onNavigate).toHaveBeenCalled()
    expect(usePalette.getState()).toMatchObject({ open: true, query: 'r' })
  })

  it('lets a page tile be dragged (to the rail), not the others', () => {
    show()
    const tasks = tiles('Work')[0]
    expect(tasks).toHaveAttribute('draggable', 'true')
    expect(tiles('You').at(-1)).toHaveAttribute('draggable', 'false')
    const data: Record<string, string> = {}
    fireEvent.dragStart(tasks, { dataTransfer: { setData: (type: string, value: string) => { data[type] = value }, effectAllowed: '' } })
    expect(data['application/x-anemo-page']).toBe('tasks')
    expect(screen.getByText('Drag a tile onto the rail to pin it')).toBeInTheDocument()
  })

  it('in a phone sheet: every page but the tabs, under responsive group headings, nothing to drag, no footer', () => {
    show({ narrow: true })
    const all = tiles('All pages')
    // Home, Chats and Tasks are tabs (and More is the sheet itself); the Inbox, off the rail on a phone, gets a tile.
    expect(names('All pages')).toEqual([
      'Inbox', 'Calendar', 'Documents', 'Files', 'Projects', 'Code', 'Automations', 'Runs', 'Profiles & Skills', 'Memory', 'Activity',
      'Focus', 'Music', 'Profile', 'Devices', 'Settings', 'Git graph', 'Reading list',
    ])
    expect(all[0].parentElement).toHaveClass('grid-cols-4', 'max-[400px]:grid-cols-3')
    expect(all[0]).toHaveAttribute('draggable', 'false')
    // Short names where room is tight, and no rail pins on a phone.
    expect(all[2]).toHaveTextContent('Docs')
    expect(screen.queryByLabelText('On the rail')).toBeNull()
    // Grouped like the launcher, under small headings, so it reads as more than a wall of icons.
    const groups = within(screen.getByRole('region', { name: 'All pages' })).getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(groups[0]).toBe('Work')
    expect(groups).toContain('You')
    expect(screen.queryByText('Drag a tile onto the rail to pin it')).toBeNull()
  })

  it('in a phone sheet: the tiles follow the phone tabs, and Edit tabs leads to Settings > Pages', async () => {
    const onNavigate = vi.fn()
    navigation = { ...DEFAULT_NAVIGATION, phone_tabs: ['notifications', 'documents', 'code', 'more'] }
    show({ narrow: true, onNavigate })
    expect(names('All pages').slice(0, 4)).toEqual(['Home', 'Chats', 'Tasks', 'Calendar'])
    expect(names('All pages')).not.toContain('Inbox')
    const edit = screen.getByRole('link', { name: 'Edit tabs' })
    expect(edit).toHaveAttribute('href', '/settings/pages#phone-tabs')
    await userEvent.click(edit)
    expect(onNavigate).toHaveBeenCalled()
  })
})
