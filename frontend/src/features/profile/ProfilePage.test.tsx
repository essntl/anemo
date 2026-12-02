import { fireEvent, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'

const state = vi.hoisted(() => ({
  profile: { display_name: 'Artem', avatar_id: null as string | null },
  saved: [] as unknown[],
  removed: 0,
  off: [] as string[],
  stats: undefined as unknown,
  ranges: [] as unknown[],
}))

vi.mock('@/features/settings/api', () => ({
  useSettings: () => ({ data: { profile: state.profile } }),
  useSaveSection: () => ({ isPending: false, mutate: (body: unknown) => state.saved.push(body) }),
}))
vi.mock('@/features/auth/api', () => ({ useMe: () => ({ data: { username: 'artemk' } }) }))
vi.mock('@/features/appearance/api', async (real) => ({
  ...(await real<object>()),
  useSetAvatar: () => ({ isPending: false, mutate: vi.fn() }),
  useRemoveAvatar: () => ({ isPending: false, mutate: () => { state.removed += 1 } }),
}))
vi.mock('@/features/settings/navigation', async (real) => ({ ...(await real<object>()), useOffPages: () => state.off }))
vi.mock('@/features/stats/api', () => ({
  useStats: (from: string, to: string) => {
    state.ranges.push([from, to])
    return { data: state.stats, isPlaceholderData: false, isError: false }
  },
}))
vi.mock('@/features/dayplan/api', () => ({
  useDayHistory: () => ({ data: { month: '2026-12', days: [], weeks: [], current_streak: 3, longest_streak: 9 } }),
  dayHistoryQuery: (month: string) => ({ queryKey: ['day-plan', 'history', month], queryFn: async () => ({}) }),
}))

const { ProfilePage } = await import('./ProfilePage')

const series = (n: number) => Array.from({ length: n }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, value: i }))
const stats = {
  start: '2026-11-26', end: '2026-12-02', timezone: 'UTC',
  focus: { total_minutes: 250, sessions: 9, completed: 8, cut_short: 1, daily_average_minutes: 35.7, current_streak: 4, longest_streak: 12, by_day: series(7), heatmap: series(7), by_hour: Array(24).fill(0) },
  tasks: { completed_by_day: series(7), created: 6, completed: 11, overdue_now: 2, top_by_focus: [] },
  projects: [],
  agents: { runs_by_day: series(7), runs: 0, documents_by_agents: 0, documents_by_you: 0 },
  plans: { days_planned: 5, planned: 20, done: 15, current_streak: 3, longest_streak: 9 },
}

const tile = (label: string) => screen.getByText(label, { selector: 'div' }).parentElement as HTMLElement

beforeEach(() => {
  stubMatchMedia()
  state.profile = { display_name: 'Artem', avatar_id: null }
  state.saved = []
  state.removed = 0
  state.off = []
  state.stats = stats
  state.ranges = []
})

describe('the Profile page', () => {
  it('shows the six tiles, the plan tiles from the range', () => {
    renderWithProviders(<ProfilePage />, '/profile')
    expect(within(tile('Focused')).getByText(/9 sessions · streak 4 days/)).toBeInTheDocument()
    expect(within(tile('Planning streak')).getByText('3 days')).toBeInTheDocument()
    expect(within(tile('Days planned')).getByText('5')).toBeInTheDocument()
    expect(within(tile('Done vs. planned')).getByText('15 / 20')).toBeInTheDocument()
    expect(within(tile('Done vs. planned')).getByText('75% done')).toBeInTheDocument()
    expect(screen.getByText('Day plans')).toBeInTheDocument()
    expect(screen.queryByText('Stats')).toBeNull()
  })

  it('edits the name where it is: Enter saves, Esc cancels, empty is the login name', () => {
    renderWithProviders(<ProfilePage />, '/profile')
    fireEvent.click(screen.getByRole('button', { name: 'Change your name (Artem)' }))
    const field = screen.getByRole('textbox', { name: 'Your name' })
    expect(field).toHaveValue('Artem')
    expect(field).toHaveAttribute('placeholder', 'artemk')
    fireEvent.change(field, { target: { value: 'Art' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(state.saved).toEqual([])
    expect(screen.queryByRole('textbox', { name: 'Your name' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Change your name (Artem)' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: '  Artem K ' } })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Your name' }), { key: 'Enter' })
    expect(state.saved).toEqual([{ display_name: 'Artem K', avatar_id: null }])

    fireEvent.click(screen.getByRole('button', { name: 'Change your name (Artem)' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your name' }), { target: { value: '' } })
    fireEvent.blur(screen.getByRole('textbox', { name: 'Your name' }))
    expect(state.saved.at(-1)).toEqual({ display_name: '', avatar_id: null })
  })

  it('the avatar opens Change and, with a picture, Remove', () => {
    state.profile = { display_name: 'Artem', avatar_id: 'a1' }
    renderWithProviders(<ProfilePage />, '/profile')
    fireEvent.click(screen.getByRole('button', { name: 'Change your picture' }))
    expect(screen.getByRole('button', { name: 'Change picture' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }))
    expect(state.removed).toBe(1)
  })

  it('takes the range from the address', () => {
    renderWithProviders(<ProfilePage />, '/profile?range=custom&from=2026-10-01&to=2026-10-31')
    expect(state.ranges.at(-1)).toEqual(['2026-10-01', '2026-10-31'])
    expect(screen.getByDisplayValue('2026-10-01')).toBeInTheDocument()
  })

  it('without Focus (switched off) leaves its parts out and keeps the rest', () => {
    state.off = ['focus']
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.queryByText('Focused', { selector: 'div' })).toBeNull()
    expect(screen.queryByText('When you focus')).toBeNull()
    expect(screen.getByText('Planning streak')).toBeInTheDocument()
    expect(screen.getByText('Day plans')).toBeInTheDocument()
  })

  it('with nothing yet: start focusing or plan your day', () => {
    state.stats = { ...stats, focus: { ...stats.focus, sessions: 0, heatmap: series(7).map((d) => ({ ...d, value: 0 })) }, tasks: { ...stats.tasks, completed: 0 }, plans: { ...stats.plans, days_planned: 0 } }
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByText('Nothing to count yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Plan your day' })).toHaveAttribute('href', '/home?plan=form')
    expect(screen.getByRole('link', { name: 'Start focusing' })).toHaveAttribute('href', '/focus')
  })
})
