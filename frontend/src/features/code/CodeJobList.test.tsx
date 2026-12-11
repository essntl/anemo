import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useProjectStore } from '@/app/projectStore'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeFilters } from './api'
import { codeJob } from './testJobs'
import type { CodeJob } from './threads'
import type { CodeUsage } from './usage'

type ListState = { isPending?: boolean; isError?: boolean; error?: Error; jobs?: CodeJob[]; projects?: string[]; usage?: CodeUsage[] }
let state: ListState = {}
const asked: CodeFilters[] = []
const refetch = vi.fn()
vi.mock('./api', () => ({
  usePrefetchCodeJob: () => () => undefined,
  useCodeUsage: () => ({ data: state.usage }),
  // The usage popup (spec 45): cache hit rates, and Refresh for a computer that runs commands.
  useCodeCache: () => ({ data: undefined }),
  useCodeDevices: () => ({ data: [] }),
  useRunCodeCommand: () => ({ isPending: false, isError: false, mutate: vi.fn() }),
  useCodeJobs: (filters: CodeFilters) => {
    asked.push(filters)
    return {
      isPending: Boolean(state.isPending), isError: Boolean(state.isError), error: state.error, refetch,
      data: state.jobs ? { pages: [{ jobs: state.jobs, projects: state.projects ?? [], has_more: false }] } : undefined,
      hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(),
    }
  },
}))

// The shared project chip (spec 30) matches jobs to Anemo projects by their repository's name.
let anemoProjects: { id: string; name: string; slug: string; archived: boolean }[] = []
vi.mock('@/features/tasks/api', () => ({ useProjects: () => ({ data: anemoProjects }) }))

const { CodeJobList } = await import('./CodeJobList')

// Radix Select scrolls to the chosen option, which jsdom can't do.
Element.prototype.scrollIntoView ??= () => {}
// The page's header (its ⋯ and Full width) asks for the screen's width; jsdom has no media queries.
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname + location.search}</output>
}

function show(url = '/code', jobId?: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes><Route path="*" element={<><CodeJobList jobId={jobId} /><Where /></>} /></Routes>
    </MemoryRouter>,
  )
}

const JOBS = [
  codeJob({ id: 'a1', title: 'Bump the version', project: 'anemo', started_at: '2026-11-23T08:00:00Z', num_turns: 10, cost_usd: 1.25, branch: 'feat/version' }),
  codeJob({ id: 'a2', thread_id: 'a1', title: 'Also the changelog', project: 'anemo', started_at: '2026-11-23T09:00:00Z', num_turns: 2, cost_usd: 0.25, state: 'running', pr_url: 'https://github.com/essntl/anemo/pull/68' }),
  codeJob({ id: 's1', title: 'Fix the footer', project: 'site', started_at: '2026-11-23T07:00:00Z', state: 'failed', device: { id: 'd2', name: 'Laptop', online: false, last_seen_at: null, share: false, start: false, cancel: false, commands: false, options: false, engines: ['claude'], engines_known: true, opencode_supported: false } }),
  codeJob({ id: 'a3', title: 'Old cleanup', project: 'anemo', started_at: '2026-11-20T07:00:00Z' }),
]

describe('the Code list', () => {
  beforeEach(() => {
    state = {}
    asked.length = 0
    vi.clearAllMocks()
  })

  it('follows the shared project chip: a job is in the Anemo project its repository is named after', () => {
    anemoProjects = [{ id: 'p1', name: 'Anemo', slug: 'anemo', archived: false }]
    useProjectStore.setState({ scope: { projectId: 'p1', view: 'all' } })
    try {
      state = { jobs: JOBS, projects: ['anemo', 'site'] }
      show('/code')
      expect(screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'))).toEqual(['anemo'])
      // The repository filter is in the ⋯ now: the row has the project chip and the state only.
      expect(screen.queryByRole('combobox', { name: 'Repository' })).toBeNull()
      act(() => useProjectStore.setState({ scope: { projectId: null, view: 'uncategorized' } }))
      expect(screen.getAllByRole('region').map((s) => s.getAttribute('aria-label'))).toEqual(['site'])
    } finally {
      anemoProjects = []
      useProjectStore.setState({ scope: { projectId: null, view: 'all' } })
    }
  })

  it('groups threads by project, newest first, one row per thread', () => {
    state = { jobs: JOBS, projects: ['anemo', 'site'] }
    show('/code', 'a1')
    const sections = screen.getAllByRole('region')
    expect(sections.map((s) => s.getAttribute('aria-label'))).toEqual(['anemo', 'site'])
    const rows = within(sections[0]).getAllByTestId('code-thread')
    expect(rows).toHaveLength(2)
    // The thread shows its first job's title and its latest job.
    expect(rows[0]).toHaveTextContent('Bump the version')
    expect(rows[0]).not.toHaveTextContent('Also the changelog')
    expect(rows[0]).toHaveTextContent('Running')
    expect(rows[0]).toHaveTextContent('1 follow-up')
    expect(rows[0]).toHaveTextContent('12 turns')
    expect(rows[0]).toHaveTextContent('$1.50 API-equivalent')
    expect(rows[0]).toHaveTextContent('#68')
    expect(rows[0]).toHaveAttribute('href', '/code/a2')
    // The open job's thread is marked.
    expect(rows[0]).toHaveAttribute('aria-current', 'page')
    expect(rows[1]).toHaveTextContent('Old cleanup')
    const site = within(sections[1]).getByTestId('code-thread')
    expect(site).toHaveTextContent('Failed')
    expect(site).toHaveTextContent('Laptop · offline')
  })

  it('names a thread by its short title when the model wrote one', () => {
    state = { jobs: [{ ...JOBS[2], short_title: 'Footer fix' }], projects: ['site'] }
    show('/code')
    const row = screen.getByTestId('code-thread')
    expect(row).toHaveTextContent('Footer fix')
    expect(row).not.toHaveTextContent('Fix the footer')
  })

  it('reads the filters from the address and keeps them in the links', () => {
    state = { jobs: [JOBS[2]], projects: ['anemo', 'site'] }
    show('/code?project=site&state=failed')
    expect(asked.at(-1)).toEqual({ project: 'site', state: 'failed' })
    expect(screen.getByTestId('code-thread')).toHaveAttribute('href', '/code/s1?project=site&state=failed')
  })

  it('a repository chosen in the ⋯: its heading leads back to all of them', async () => {
    state = { jobs: [JOBS[2]], projects: ['anemo', 'site'] }
    show('/code?project=site&state=failed')
    await userEvent.click(within(screen.getByRole('region', { name: 'site' })).getByRole('button', { name: 'All repositories' }))
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/code\?state=failed$/)
  })

  it('ignores a state it does not know', () => {
    state = { jobs: [] }
    show('/code?state=exploded')
    expect(asked.at(-1)).toEqual({ project: null, state: null })
  })

  it('puts a chosen filter into the address', async () => {
    state = { jobs: JOBS, projects: ['anemo', 'site'] }
    show('/code')
    screen.getByRole('combobox', { name: 'State' }).focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('option', { name: 'Exited without result' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/code?state=exited_without_result')
    expect(asked.at(-1)).toEqual({ project: null, state: 'exited_without_result' })
  })

  it('shows skeleton rows while loading', () => {
    state = { isPending: true }
    show()
    expect(screen.getByLabelText('Loading…')).toHaveAttribute('aria-busy', 'true')
  })

  it('offers a new job and device setup when there are no jobs', () => {
    state = { jobs: [] }
    show()
    expect(screen.getByText('No coding jobs yet')).toBeInTheDocument()
    expect(screen.getByText(/connect Anemo Desktop/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Start a job' })).toBeEnabled()
    expect(screen.getByRole('link', { name: 'Open Devices' })).toHaveAttribute('href', '/settings/devices')
  })

  it('offers to clear the filters when none match', async () => {
    state = { jobs: [] }
    show('/code?project=site')
    expect(screen.getByText('No jobs match these filters')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/code$/)
  })

  it('shows an error with a way to try again', async () => {
    state = { isError: true, error: new Error('The server is down') }
    show()
    expect(screen.getByText('The server is down')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })
})

describe('the usage indicator', () => {
  beforeEach(() => {
    state = { jobs: JOBS }
  })

  it('shows nothing until a computer reported its usage', () => {
    show()
    expect(screen.queryByTestId('code-usage')).toBeNull()
  })

  it('shows each window’s share, the reset of a window near its limit, and when it was seen', () => {
    const soon = new Date(Date.now() + 2 * 3600_000).toISOString()
    state.usage = [{
      device_id: 'dev-1', device_name: 'Desk PC', engine: 'claude', status: 'allowed_warning', limit_type: 'five_hour', resets_at: soon,
      windows: [
        { name: 'five_hour', utilization: 0.91, resets_at: soon, status: 'allowed_warning' },
        { name: 'seven_day', utilization: 0.25, resets_at: new Date(Date.now() + 3 * 86400_000).toISOString(), status: 'allowed' },
      ],
      observed_at: new Date(Date.now() - 5 * 60_000).toISOString(), job_id: null,
    }]
    show()
    const bar = screen.getByTestId('code-usage')
    expect(within(bar).getByText('91%')).toBeTruthy()
    expect(within(bar).getByText('25%')).toBeTruthy()
    expect(within(bar).getByText(/^resets /)).toBeTruthy()
    // When it was measured is in the popup, not in the row.
    expect(within(bar).queryByText(/as of /)).toBeNull()
    const meters = within(bar).getAllByRole('meter')
    expect(meters[0].getAttribute('aria-valuenow')).toBe('91')
    const button = within(bar).getAllByRole('button')[0]
    expect(screen.queryByRole('group', { name: 'Claude subscription usage' })).toBeNull()
    fireEvent.focus(button) // a keyboard reaches it too; a tap is a click
    const popup = screen.getByRole('group', { name: 'Claude subscription usage' })
    expect(popup).toHaveTextContent(/Measured 5 min.? ago/)
    expect(popup).toHaveTextContent('Weekly')
    expect(popup.textContent?.match(/resets /g)?.length).toBe(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Claude subscription usage' })).toBeNull()
    // One computer: its name isn't repeated.
    expect(within(bar).queryByText('Desk PC')).toBeNull()
  })

  it('switches between Claude Code, Antigravity and OpenCode and badges jobs with engine cost format', async () => {
    const onEngine = vi.fn()
    state = {
      jobs: [
        codeJob({ id: 'agy-1', engine: 'antigravity', title: 'Add tests', project: 'anemo', cost_usd: 0.4, started_at: '2026-11-23T10:05:00Z' }),
        codeJob({ id: 'oc-1', engine: 'opencode', title: 'Local refactor', project: 'anemo', cost_usd: 0.12, started_at: '2026-11-23T10:00:00Z' }),
      ],
      projects: ['anemo'],
    }
    render(
      <MemoryRouter initialEntries={['/code']}>
        <Routes><Route path="*" element={<CodeJobList engine="claude" onEngine={onEngine} />} /></Routes>
      </MemoryRouter>,
    )
    const rows = screen.getAllByTestId('code-thread')
    expect(rows[0]).toHaveTextContent('Antigravity')
    expect(rows[0]).toHaveTextContent('$0.40 API-equivalent')
    expect(rows[1]).toHaveTextContent('OpenCode')
    expect(rows[1]).toHaveTextContent('$0.12')
    expect(rows[1]).not.toHaveTextContent('API-equivalent')

    const switcher = screen.getByTestId('code-engine-switch')
    await userEvent.click(within(switcher).getByRole('radio', { name: 'Antigravity' }))
    expect(onEngine).toHaveBeenCalledWith('antigravity')
    await userEvent.click(within(switcher).getByRole('radio', { name: 'OpenCode' }))
    expect(onEngine).toHaveBeenCalledWith('opencode')
  })
})

