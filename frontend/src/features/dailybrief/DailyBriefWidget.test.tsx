import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DailyBriefMcpTool, DailyBriefSettings, DailyBriefState } from './api'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  save: vi.fn(),
  state: null as DailyBriefState | null,
  settings: null as DailyBriefSettings | null,
  mcpTools: [] as DailyBriefMcpTool[],
}))

vi.mock('./api', () => ({
  useDailyBrief: () => ({ data: mocks.state, error: null }),
  useRefreshDailyBrief: () => ({ mutate: mocks.refresh, isPending: false, error: null }),
  useDailyBriefMcpTools: () => ({ data: mocks.mcpTools }),
}))
vi.mock('@/features/settings/api', () => ({
  useSettings: () => ({ data: mocks.settings ? { daily_brief: mocks.settings } : undefined }),
  useSaveSection: () => ({ mutate: mocks.save, isPending: false, error: null }),
}))
vi.mock('@/features/providers/api', () => ({
  useModels: () => ({ data: [] }),
}))

const { DailyBriefInboxCard, DailyBriefWidget } = await import('./DailyBriefWidget')
const { DailyBriefSettingsPage } = await import('./DailyBriefSettingsPage')

const item = { id: 'daily_brief' as const, w: 1 as const, h: 2 as const, hidden: false, pinned: false, options: {}, grid: null }

beforeEach(() => {
  mocks.refresh.mockReset()
  mocks.save.mockReset()
  mocks.state = {
    enabled: true,
    running: false,
    next_run_at: '2026-12-05T07:00:00Z',
    latest: {
      id: 'b2',
      content: '- Finish Q4 summary\n- 10:00 Sync with design\n- artemk: 2 new bookings',
      status: 'completed',
      urgent: true,
      error: null,
      model_label: 'fake/mini',
      tool_calls: [],
      created_at: '2026-12-04T07:00:00Z',
      finished_at: '2026-12-04T07:00:05Z',
    },
    history: [
      {
        id: 'b2',
        content: '- Finish Q4 summary\n- 10:00 Sync with design\n- artemk: 2 new bookings',
        status: 'completed',
        urgent: true,
        error: null,
        model_label: 'fake/mini',
        tool_calls: [],
        created_at: '2026-12-04T07:00:00Z',
        finished_at: '2026-12-04T07:00:05Z',
      },
      {
        id: 'b1',
        content: '- Yesterday brief line',
        status: 'completed',
        urgent: false,
        error: null,
        model_label: 'fake/mini',
        tool_calls: [],
        created_at: '2026-12-03T07:00:00Z',
        finished_at: '2026-12-03T07:00:05Z',
      },
    ],
  }
  mocks.settings = {
    enabled: true,
    schedule: 'weekdays',
    time: '08:00',
    model_id: null,
    extra_checks: 'Check artemk bookings',
    mcp_tools: [],
    notify: true,
    skip_notify_if_quiet: true,
  }
  mocks.mcpTools = [
    {
      capability: 'mcp.artemk.list_bookings',
      server_id: 's1',
      server_name: 'artemk',
      server_slug: 'artemk',
      tool_name: 'list_bookings',
      description: 'Read bookings',
      read_only: true,
      enabled: true,
    },
    {
      capability: 'mcp.artemk.cancel_booking',
      server_id: 's1',
      server_name: 'artemk',
      server_slug: 'artemk',
      tool_name: 'cancel_booking',
      description: 'Cancel a booking',
      read_only: false,
      enabled: true,
    },
  ]
})

describe('DailyBriefWidget and DailyBriefInboxCard', () => {
  it('renders the concise brief, attention badge, and refreshes on demand', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><DailyBriefWidget item={item} /></MemoryRouter>)
    expect(screen.getByText(/Finish Q4 summary/)).toBeInTheDocument()
    expect(screen.getByText(/artemk: 2 new bookings/)).toBeInTheDocument()
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh now' }))
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  it('shows the compact Daily Brief card in Inbox when enabled', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><DailyBriefInboxCard /></MemoryRouter>)
    expect(screen.getByText('Daily Brief')).toBeInTheDocument()
    expect(screen.getByText(/Finish Q4 summary/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Refresh now' }))
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })
})

describe('DailyBriefSettingsPage', () => {
  it('allows toggling read-only MCP tools while blocking write tools', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><DailyBriefSettingsPage /></MemoryRouter>)
    const readTool = screen.getByRole('button', { name: /list_bookings/ })
    const writeTool = screen.getByRole('button', { name: /cancel_booking/ })
    expect(readTool).toBeEnabled()
    expect(writeTool).toBeDisabled()
    expect(screen.getByText('Write tool blocked')).toBeInTheDocument()
    await user.click(readTool)
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ mcp_tools: ['mcp.artemk.list_bookings'] }))
  })
})
