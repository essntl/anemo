import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLocaleForTest } from '@/lib/i18n'

const puts = vi.hoisted(() => ({ calls: [] as { path: string; body: unknown }[] }))

vi.mock('@/api/client', () => ({
  api: {
    GET: async () => ({ data: undefined }),
    PUT: async (path: string, init: { body: unknown }) => { puts.calls.push({ path, body: init.body }); return { data: init.body } },
  },
  unwrap: (r: { data: unknown }) => r.data,
  errorMessage: (e: unknown) => String(e),
}))

const { PagesPage } = await import('./PagesPage')
const { DEFAULT_NAVIGATION } = await import('../navigation')

function show(navigation: unknown = DEFAULT_NAVIGATION) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  qc.setQueryData(['settings'], { navigation })
  render(<QueryClientProvider client={qc}><MemoryRouter><PagesPage /></MemoryRouter></QueryClientProvider>)
}
const names = (region: string) => within(screen.getByRole('region', { name: region })).queryAllByRole('listitem').map((li) => li.querySelector('[data-page-name]')?.textContent)

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  puts.calls.length = 0
  // What Radix Select needs from a browser and jsdom lacks.
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => {}
  Element.prototype.scrollIntoView = () => {}
})
afterEach(() => {
  setLocaleForTest('en')
  vi.unstubAllGlobals()
})

describe('Settings > Pages', () => {
  it('starts with the tabs when using the phone layout', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    show()
    expect(screen.getAllByRole('heading')[0]).toHaveTextContent('Phone tabs')
  })

  it('lists every page where it is', () => {
    show()
    expect(screen.getAllByRole('heading')[0]).toHaveTextContent('Pages')
    expect(names('Rail')).toEqual(['Home', 'Inbox', 'Chats', 'Tasks', 'Documents', 'Code'])
    expect(names('All pages')).toEqual(['Calendar', 'Files', 'Projects', 'Focus', 'Music', 'Runs', 'Automations', 'Profiles & Skills', 'Memory', 'Activity'])
    expect(screen.getByText('Every page is on.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reset' })).toBeDisabled()
  })

  it('moves a page up and saves the new order', async () => {
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Move Music up' }))
    await waitFor(() => expect(puts.calls).toHaveLength(1))
    expect(puts.calls[0].path).toBe('/api/settings/navigation')
    expect((puts.calls[0].body as typeof DEFAULT_NAVIGATION).more.slice(0, 5)).toEqual(['calendar', 'files', 'projects', 'music', 'focus'])
    // The first of a list cannot go further up.
    expect(screen.getByRole('button', { name: 'Move Home up' })).toBeDisabled()
  })

  it('turns a page off, and offers no “Off” for Home and the Inbox', async () => {
    show()
    await userEvent.click(screen.getByRole('combobox', { name: 'Where Music goes' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Off' }))
    await waitFor(() => expect(puts.calls).toHaveLength(1))
    expect(puts.calls[0].body).toEqual({ ...DEFAULT_NAVIGATION, more: DEFAULT_NAVIGATION.more.filter((id) => id !== 'music'), off: ['music'] })
    await waitFor(() => expect(names('Off')).toEqual(['Music']))

    await userEvent.click(screen.getByRole('combobox', { name: 'Where Inbox goes' }))
    expect(await screen.findByRole('option', { name: 'All pages' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Off' })).not.toBeInTheDocument()
  })

  it('goes back to the default arrangement', async () => {
    show({ pinned: ['home'], more: ['tasks'], off: ['music'] })
    await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(puts.calls.at(-1)?.body).toEqual(DEFAULT_NAVIGATION))
  })

  it('is shown in the chosen language', () => {
    setLocaleForTest('uk', { Music: 'Музика', Rail: 'Панель ліворуч', 'Move {page} up': 'Перемістити «{page}» вище' })
    show()
    expect(screen.getByRole('region', { name: 'Панель ліворуч' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Перемістити «Музика» вище' })).toBeInTheDocument()
  })

  describe('the phone tabs', () => {
    const slot = (n: number) => screen.getByRole('combobox', { name: `Tab ${n}` })
    const choose = async (n: number, option: string) => {
      await userEvent.click(slot(n))
      await userEvent.click(await screen.findByRole('option', { name: option }))
    }
    const saved = () => (puts.calls.at(-1)?.body as typeof DEFAULT_NAVIGATION).phone_tabs

    it('shows the four tabs with the new chat in the middle', () => {
      show()
      expect([1, 2, 3, 4].map((n) => slot(n).textContent)).toEqual(['Home', 'Chats', 'Tasks', 'More'])
      const list = screen.getByRole('list', { name: 'Phone tabs' })
      const rows = within(list).getAllByRole('listitem').map((li) => li.getAttribute('aria-label') ?? li.querySelector('[role="combobox"]')?.getAttribute('aria-label'))
      expect(rows).toEqual(['Tab 1', 'Tab 2', 'New chat, always in the middle', 'Tab 3', 'Tab 4'])
    })

    it('puts a page in a slot and saves the tabs with the rest of the navigation', async () => {
      show()
      await choose(3, 'Calendar')
      await waitFor(() => expect(puts.calls).toHaveLength(1))
      expect(puts.calls[0].path).toBe('/api/settings/navigation')
      expect(puts.calls[0].body).toEqual({ ...DEFAULT_NAVIGATION, phone_tabs: ['home', 'chats', 'calendar', 'more'] })
    })

    it('swaps a page that is already a tab', async () => {
      show()
      await choose(1, 'Tasks')
      await waitFor(() => expect(saved()).toEqual(['tasks', 'chats', 'home', 'more']))
    })

    it('moves More but never removes it', async () => {
      show()
      // The slot of More offers only the other tabs: choosing one swaps them.
      await userEvent.click(slot(4))
      const options = (await screen.findAllByRole('option')).map((o) => o.textContent)
      expect(options).toEqual(['Home', 'Chats', 'Tasks', 'More'])
      await userEvent.click(screen.getByRole('option', { name: 'Home' }))
      await waitFor(() => expect(saved()).toEqual(['more', 'chats', 'tasks', 'home']))
    })

    it('offers no page that is off', async () => {
      show({ ...DEFAULT_NAVIGATION, more: DEFAULT_NAVIGATION.more.filter((id) => id !== 'music'), off: ['music'] })
      await userEvent.click(slot(1))
      expect(await screen.findByRole('option', { name: 'Calendar' })).toBeInTheDocument()
      expect(screen.queryByRole('option', { name: 'Music' })).toBeNull()
    })
  })
})
