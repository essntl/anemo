import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useProjectStore } from '@/app/projectStore'
import { projectsKey, type Project } from '@/features/tasks/api'
import type { Conversation } from '../api'

const useConversations = vi.fn((_q: string, _filters: unknown) => ({ data: [] as Conversation[] }))
vi.mock('../api', () => ({ useConversations: (q: string, filters: unknown) => useConversations(q, filters), usePrefetchChat: () => () => {} }))
// The rows themselves are ChatRow's: here just their titles.
vi.mock('./ChatRow', () => ({ ChatRow: ({ conv }: { conv: Conversation }) => <div data-testid="chat">{conv.title}</div> }))

const { ChatsPanel, ageGroup, groupByAge } = await import('./ChatsPanel')

const NOW = new Date(2026, 10, 29, 15, 0)
const at = (daysAgo: number, hour = 10) => new Date(2026, 10, 29 - daysAgo, hour).toISOString()
const chat = (id: string, last: string, extra: Partial<Conversation> = {}) =>
  ({ id, title: `Chat ${id}`, last_message_at: last, pinned: false, temporary: false, ...extra }) as Conversation
const project = (id: string, name: string) => ({ id, name, color: '#1f9d6b', archived: false }) as Project

function show(chats: Conversation[] = [], projects: Project[] = [], variant: 'panel' | 'page' = 'panel') {
  useConversations.mockImplementation(() => ({ data: chats }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(projectsKey, projects)
  render(<QueryClientProvider client={client}><MemoryRouter><ChatsPanel variant={variant} /></MemoryRouter></QueryClientProvider>)
}
const lastFilters = () => useConversations.mock.calls.at(-1)?.[1]

/** The window's width: what each `(min-width: …)` query answers. */
const windowWidth = (width: number) =>
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  })

beforeEach(() => {
  useConversations.mockClear()
  useProjectStore.setState({ scope: { projectId: null, view: 'all' } })
  // A desktop window, where the panel sits beside the page.
  windowWidth(1440)
  return () => vi.unstubAllGlobals()
})

describe('the groups of the Chats panel', () => {
  it('sorts a chat by its last message, in calendar days', () => {
    expect(ageGroup(chat('a', at(0, 0)), NOW)).toBe('today')
    expect(ageGroup(chat('a', at(1, 23)), NOW)).toBe('yesterday')
    expect(ageGroup(chat('a', at(6)), NOW)).toBe('week')
    expect(ageGroup(chat('a', at(30)), NOW)).toBe('older')
    expect(ageGroup(chat('a', at(30), { pinned: true }), NOW)).toBe('pinned')
    expect(ageGroup(chat('a', at(0), { temporary: true, pinned: true }), NOW)).toBe('temporary')
  })

  it('lists the groups in order and leaves empty ones out', () => {
    const groups = groupByAge([chat('old', at(40)), chat('t', at(0)), chat('star', at(2), { pinned: true }), chat('y', at(1))], NOW)
    expect(groups.map((g) => [g.group, g.chats.map((c) => c.id)])).toEqual([
      ['pinned', ['star']],
      ['today', ['t']],
      ['yesterday', ['y']],
      ['older', ['old']],
    ])
  })

  it('shows each group under its heading', () => {
    show([chat('star', at(3), { pinned: true }), chat('now', new Date().toISOString())])
    expect(within(screen.getByRole('region', { name: 'Pinned' })).getByText('Chat star')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Today' })).getByText('Chat now')).toBeInTheDocument()
  })
})

describe('the Chats panel', () => {
  it('has a header with a new chat button and a filter', async () => {
    show()
    expect(screen.getByRole('heading', { name: 'Chats' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument()
    await userEvent.type(screen.getByRole('textbox', { name: 'Filter chats' }), 'plan')
    await vi.waitFor(() => expect(useConversations.mock.calls.at(-1)?.[0]).toBe('plan'))
  })

  it('a project chip filters the list and is the Chats choice, so a new chat goes into it', async () => {
    show([], [project('p1', 'Anemo'), project('p2', 'Tech')])
    const chips = screen.getByRole('group', { name: 'Project' })
    expect(within(chips).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    expect(lastFilters()).toEqual({ noProject: false })
    await userEvent.click(within(chips).getByRole('button', { name: 'Anemo' }))
    expect(useProjectStore.getState().scope).toEqual({ projectId: 'p1', view: 'all' })
    expect(lastFilters()).toEqual({ projectId: 'p1' })
    expect(within(chips).getByRole('button', { name: 'Anemo' })).toHaveAttribute('aria-pressed', 'true')
    // The chosen chip again (or All) goes back to every chat.
    await userEvent.click(within(chips).getByRole('button', { name: 'Anemo' }))
    expect(useProjectStore.getState().scope).toEqual({ projectId: null, view: 'all' })
  })

  it('shows a few project chips and the rest behind +N', async () => {
    show([], ['A', 'B', 'C', 'D', 'E'].map((n) => project(n, n)))
    const chips = screen.getByRole('group', { name: 'Project' })
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'A', 'B', 'C', '+2'])
    await userEvent.click(within(chips).getByRole('button', { name: '+2' }))
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'A', 'B', 'C', 'D', 'E'])
  })

  it('keeps a chosen project past the first few among the chips', () => {
    useProjectStore.setState({ scope: { projectId: 'E', view: 'all' } })
    show([], ['A', 'B', 'C', 'D', 'E'].map((n) => project(n, n)))
    const chips = screen.getByRole('group', { name: 'Project' })
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'A', 'B', 'C', 'E', '+1'])
    expect(within(chips).getByRole('button', { name: 'E' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('without projects has no chips', () => {
    show([chat('a', at(0))])
    expect(screen.queryByRole('group', { name: 'Project' })).toBeNull()
  })
})

describe('a phone’s Chats page (the panel as a page)', () => {
  // A phone's window (its ⋯ menu asks).
  beforeEach(() => {
    windowWidth(390)
  })

  it('lists each chat as a row that opens it, with its time and the matching text', () => {
    // A chat from today shows its time: the clock is pinned to that day (from the next day on,
    // the row shows the weekday instead, and this test failed once the date moved on).
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 29, 14, 0))
    onTestFinished(() => {
      vi.useRealTimers()
    })
    show([chat('a', new Date(2026, 10, 29, 12, 32).toISOString(), { snippet: 'Job started on the VM' } as Partial<Conversation>)], [], 'page')
    const row = screen.getByRole('link', { name: /Chat a/ })
    expect(row).toHaveAttribute('href', '/c/a')
    expect(row).toHaveTextContent('12:32')
    expect(row).toHaveTextContent('Job started on the VM')
    // Not the panel's row (with a new chat button beside the title).
    expect(screen.queryByTestId('chat')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull()
  })

  it('has the filter behind a search button', async () => {
    show([], [], 'page')
    expect(screen.getByRole('heading', { name: 'Chats' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Filter chats' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Search chats' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'Filter chats' }), 'bus')
    await vi.waitFor(() => expect(useConversations.mock.calls.at(-1)?.[0]).toBe('bus'))
    await userEvent.click(screen.getByRole('button', { name: 'Close the search' }))
    expect(screen.queryByRole('textbox', { name: 'Filter chats' })).toBeNull()
    await vi.waitFor(() => expect(useConversations.mock.calls.at(-1)?.[0]).toBe(''))
  })

  it('shows every project chip, in a row that scrolls', () => {
    show([], ['A', 'B', 'C', 'D', 'E'].map((n) => project(n, n)), 'page')
    const chips = screen.getByRole('group', { name: 'Project' })
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['All', 'A', 'B', 'C', 'D', 'E'])
    expect(chips).toHaveClass('overflow-x-auto')
  })
})

describe('a tablet’s Chats page, upright (spec 28 §4)', () => {
  beforeEach(() => {
    windowWidth(820)
  })

  it('has the filter field at hand and New chat as its button', async () => {
    show([chat('a', at(0))], [], 'page')
    expect(screen.getByRole('link', { name: /Chat a/ })).toHaveAttribute('href', '/c/a')
    expect(screen.queryByRole('button', { name: 'Search chats' })).toBeNull()
    await userEvent.type(screen.getByRole('textbox', { name: 'Filter chats' }), 'bus')
    await vi.waitFor(() => expect(useConversations.mock.calls.at(-1)?.[0]).toBe('bus'))
    expect(screen.getByRole('button', { name: 'New chat' })).toBeInTheDocument()
  })
})
