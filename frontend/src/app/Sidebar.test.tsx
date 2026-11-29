import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePalette } from '@/features/search/paletteStore'

// The parts of the sidebar this test is not about.
vi.mock('@/features/chat/components/ConversationList', () => ({ ConversationList: () => null }))
vi.mock('@/features/views/ViewLinks', () => ({ ViewLinks: () => null }))
vi.mock('@/features/plugins/slots', () => ({ PluginLinks: () => null }))
vi.mock('./ScopeControl', () => ({ ScopeControl: () => null }))
vi.mock('./PagesFolder', () => ({ PagesFolder: () => null }))
vi.mock('./badges', () => ({ InboxBadge: () => null }))
vi.mock('./pageList', () => ({ usePages: () => ({ pinned: [], more: [] }) }))

const { Sidebar } = await import('./Sidebar')
const show = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>)

beforeEach(() => usePalette.setState({ open: false }))

// The desktop sidebar is gone (spec 28): the rail's search is tested in Rail.test.tsx.
describe('search in the phone menu', () => {
  it('sits in the menu header, and closes the menu before the search opens', async () => {
    const close = vi.fn()
    show(<Sidebar onClose={close} />)
    const header = screen.getByRole('button', { name: 'Close menu' }).parentElement!
    const search = within(header).getByRole('button', { name: 'Search' })
    expect(search).toHaveAttribute('title', 'Search (Ctrl+K)')
    await userEvent.click(search)
    expect(close).toHaveBeenCalled()
    expect(usePalette.getState().open).toBe(true)
  })
})
