import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useProjectStore } from '@/app/projectStore'
import type { ChatFilters } from '../api'
import { ChatsPage, showsChatList } from './ChatsPage'

/* All chats follows the shared project chip; its own project picker beside it is gone (30 Nov). */

const asked = vi.hoisted(() => ({ filters: [] as unknown[] }))
const PROJECTS = [{ id: 'p1', name: 'Anemo', color: '#7c3aed', archived: false }]
const CHATS = [
  { id: 'c1', title: 'First chat', project_id: 'p1', updated_at: '2026-11-30T07:00:00Z', tags: [], favorite: false, archived: false },
  { id: 'c2', title: 'Second chat', project_id: null, updated_at: '2026-11-30T06:00:00Z', tags: [], favorite: false, archived: false },
]

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  useConversations: (_q: string, filters: ChatFilters) => {
    asked.filters.push(filters)
    return { data: CHATS, isSuccess: true, isFetching: false, error: null }
  },
  useChatTags: () => ({ data: [] }),
  useBulkChats: () => ({ mutate: vi.fn(), error: null }),
}))
vi.mock('@/features/tasks/api', async (original) => ({
  ...(await original<typeof import('@/features/tasks/api')>()),
  useProjects: () => ({ data: PROJECTS }),
}))
vi.mock('../chatActions', async (original) => ({
  ...(await original<typeof import('../chatActions')>()),
  useChatActions: () => [],
}))

function Where() {
  const { search } = useLocation()
  return <output data-testid="where">{search}</output>
}

function show(url: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[url]}>
        <ChatsPage />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const lastFilters = () => asked.filters.at(-1) as ChatFilters

describe('All chats and the shared project chip', () => {
  beforeEach(() => {
    asked.filters.length = 0
    useProjectStore.setState({ scope: { projectId: null, view: 'all' } })
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), addEventListener() {}, removeEventListener() {} }))
  })

  it('has no project picker of its own, and lists what the chip shows', () => {
    useProjectStore.setState({ scope: { projectId: 'p1', view: 'all' } })
    show('/chats?all=1')
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull()
    expect(lastFilters()).toMatchObject({ projectId: 'p1', noProject: false })
  })

  it('Uncategorized on the chip: the chats in no project', () => {
    useProjectStore.setState({ scope: { projectId: null, view: 'uncategorized' } })
    show('/chats?all=1')
    expect(lastFilters()).toMatchObject({ projectId: null, noProject: true })
  })

  it('an old ?project= link chooses that project on the chip once, and leaves the address', () => {
    show('/chats?all=1&project=p1')
    expect(useProjectStore.getState().scope.projectId).toBe('p1')
    expect(screen.getByTestId('where')).toHaveTextContent(/^\?all=1$/)
  })

  it('only offers bulk actions for a current selection', async () => {
    show('/chats?all=1')
    const toolbar = () => screen.queryByRole('toolbar', { name: 'Actions for the selected chats' })
    expect(toolbar()).toBeNull()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select First chat' }))
    expect(toolbar()).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(toolbar()).toBeNull()
  })

  it('keeps a pending search with the chosen sort and clears filters without resetting that sort', async () => {
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.scrollIntoView = () => {}
    show('/chats?all=1&tag=work')
    const input = screen.getByRole('textbox', { name: 'Search chats' })
    await userEvent.type(input, 'plan')
    await userEvent.click(screen.getByRole('combobox', { name: 'Sort by' }))
    await userEvent.click(screen.getByRole('option', { name: 'Title A–Z' }))
    const where = screen.getByTestId('where')
    await waitFor(() => expect(where).toHaveTextContent('q=plan'))
    expect(where).toHaveTextContent('sort=title')
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(input).toHaveValue('')
    expect(where).toHaveTextContent(/^\?all=1&sort=title$/)
  })
})


describe('what /chats shows', () => {
  it('is the chat list below 1024px (a phone, a tablet upright)', () => {
    expect(showsChatList(false, new URLSearchParams())).toBe(true)
  })

  it('is All chats from 1024px', () => {
    expect(showsChatList(true, new URLSearchParams())).toBe(false)
  })

  it('is All chats when the address asks for it or has filters', () => {
    expect(showsChatList(false, new URLSearchParams('all=1'))).toBe(false)
    expect(showsChatList(false, new URLSearchParams('tag=work'))).toBe(false)
  })
})
