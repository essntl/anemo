import { useCapture } from '@/features/capture/captureStore'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAVIGATION, movePage, type Navigation } from '@/features/settings/navigation'

// The parts of the bar this test is not about.
vi.mock('./badges', () => ({ InboxBadge: () => <span data-testid="inbox-badge">3</span>, RunsBadge: () => null, MemoryBadge: () => null }))
vi.mock('./Launcher', () => ({ LauncherContent: ({ narrow }: { narrow?: boolean }) => <div data-testid="launcher" data-narrow={narrow}><input aria-label="Search" /></div> }))
vi.mock('@/components/ui/useToastLift', () => ({ useToastLift: () => {} }))
let navigation: Navigation = DEFAULT_NAVIGATION
vi.mock('@/features/settings/api', () => ({ useSettings: () => ({ data: { navigation } }) }))

const { MobileTabBar, activeTab } = await import('./MobileTabBar')

const show = (at = '/home') => render(<MemoryRouter initialEntries={[at]}><MobileTabBar /></MemoryRouter>)
const bar = () => within(screen.getByRole('navigation', { name: 'Main' }))
/** The bar's items from left to right: a tab's label, or "+" for capture. */
const items = () => [...screen.getByRole('navigation', { name: 'Main' }).querySelectorAll('a, button')].map((el) => el.getAttribute('aria-label') === 'Capture' ? '+' : el.textContent)
const current = () => bar().queryAllByRole('link').concat(bar().queryAllByRole('button')).filter((el) => el.getAttribute('aria-current') === 'page').map((el) => el.getAttribute('aria-label') ?? el.textContent)

beforeEach(() => {
  navigation = DEFAULT_NAVIGATION
})

describe('the phone tab bar', () => {
  it('shows the default tabs with capture in the middle (spec 34: its sheet also starts a new chat)', async () => {
    show()
    expect(items()).toEqual(['Home', 'Chats', '+', 'Tasks', 'More'])
    await userEvent.click(bar().getByRole('button', { name: 'Capture' }))
    expect(useCapture.getState().open).toBe(true)
    expect(bar().getByRole('link', { name: 'Tasks' })).toHaveAttribute('href', '/tasks')
  })

  it('follows the phone tabs of Settings > Pages, in their order', () => {
    navigation = { ...DEFAULT_NAVIGATION, phone_tabs: ['notifications', 'more', 'documents', 'code'] }
    show()
    // Documents is "Docs" where room is tight.
    expect(items()).toEqual(['3Inbox', 'More', '+', 'Docs', 'Code'])
    expect(bar().getByTestId('inbox-badge')).toBeInTheDocument()
  })

  it('skips a tab whose page was turned off', () => {
    navigation = movePage({ ...DEFAULT_NAVIGATION, phone_tabs: ['home', 'music', 'tasks', 'more'] }, 'music', 'off')
    show()
    expect(items()).not.toContain('Music')
    expect(items()).toHaveLength(5)
  })

  it('marks the tab of the page you are on: Chats on a chat, the ＋ on a new chat, More elsewhere', () => {
    const { unmount } = show('/c/123')
    expect(current()).toEqual(['Chats'])
    unmount()
    const second = show('/')
    expect(current()).toEqual([])
    expect(bar().getByRole('button', { name: 'Capture' })).toHaveAttribute('data-new-chat', 'true')
    second.unmount()
    show('/files')
    expect(current()).toEqual(['More'])
  })

  it('opens the launcher in a sheet from More', async () => {
    show()
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(bar().getByRole('button', { name: 'More' }))
    const sheet = screen.getByRole('dialog', { name: 'More' })
    expect(sheet).toHaveClass('sheet')
    expect(within(sheet).getByTestId('launcher')).toHaveAttribute('data-narrow', 'true')
  })

  it('does not focus its search on a touch screen, so the keyboard stays down (spec 30)', async () => {
    const real = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener() {}, removeEventListener() {} })) as never
    try {
      show()
      await userEvent.click(bar().getByRole('button', { name: 'More' }))
      const sheet = screen.getByRole('dialog', { name: 'More' })
      expect(sheet.querySelector('input')).not.toBeNull()
      expect(sheet.querySelector('input')).not.toHaveFocus()
      // Up and down only: it never scrolls sideways.
      expect(within(sheet).getByTestId('launcher').parentElement).toHaveClass('overflow-x-hidden')
    } finally {
      window.matchMedia = real
    }
  })
})

describe('which tab is current', () => {
  const tabs = DEFAULT_NAVIGATION.phone_tabs
  it('goes by the page of the address', () => {
    expect(activeTab('/home', tabs)).toBe('home')
    expect(activeTab('/chats', tabs)).toBe('chats')
    expect(activeTab('/c/abc', tabs)).toBe('chats')
    expect(activeTab('/tasks', tabs)).toBe('tasks')
  })
  it('counts a new chat as the ＋, and a page that is no tab as More', () => {
    expect(activeTab('/', tabs)).toBe('new')
    expect(activeTab('/files', tabs)).toBe('more')
    expect(activeTab('/settings/pages', tabs)).toBe('more')
    expect(activeTab('/documents/1', ['home', 'documents', 'tasks', 'more'])).toBe('documents')
  })
})
