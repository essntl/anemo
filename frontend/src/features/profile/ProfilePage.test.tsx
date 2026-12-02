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
const week = { week: '2026-W49', start: '2026-11-30', days_planned: 2, planned: 6, done: 4, focus_minutes: 95, review_document_id: null }
const planned = { day: '2026-12-01', on: true, planned: 5, done: 4, focus_minutes: 95, document_id: null }
vi.mock('@/features/dayplan/api', () => ({
  useDayHistory: () => ({ data: { month: '2026-12', days: [planned], weeks: [week], current_streak: 3, longest_streak: 9 } }),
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
    expect(within(tile('Plan done')).getByText('15 / 20')).toBeInTheDocument()
    expect(within(tile('Plan done')).getByText('75% done')).toBeInTheDocument()
    expect(screen.getByText('Day plans')).toBeInTheDocument()
    expect(screen.queryByText('Stats')).toBeNull()
  })

  it('has your name as its heading, no "Profile" title on the page, and "Profile" as the tab title', () => {
    const { unmount } = renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Artem')
    expect(screen.queryByRole('heading', { name: 'Profile' })).toBeNull()
    expect(document.title).toBe('Profile · Anemo')
    unmount()
    expect(document.title).not.toBe('Profile · Anemo')
  })

  it('shows the avatar as a rounded square (the cards\' corners), with your initials when there is no picture', () => {
    renderWithProviders(<ProfilePage />, '/profile')
    const box = screen.getByTestId('profile-avatar')
    expect(within(box).getByTestId('avatar-initials')).toHaveClass('rounded-card')
    expect(within(box).getByTestId('avatar-initials')).not.toHaveClass('rounded-full')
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

  it('with Focus on, the weeks and the days show their focus time', () => {
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByRole('columnheader', { name: 'Focused' })).toBeInTheDocument()
    expect(screen.getByText('1h 35m')).toBeInTheDocument()
    expect(document.querySelector('[data-day="2026-12-01"]')?.getAttribute('aria-label')).toMatch(/focus/)
  })

  it('without Focus (switched off) leaves every focus part out and keeps the rest, closed up', () => {
    state.off = ['focus']
    renderWithProviders(<ProfilePage />, '/profile')
    for (const gone of ['Focused', 'Daily average']) expect(screen.queryByText(gone, { selector: 'div' })).toBeNull()
    for (const gone of ['Focus per day', 'Focus per week', 'Top tasks by focus', 'When you focus', 'Sessions', 'Last 6 months']) {
      expect(screen.queryByRole('heading', { name: gone })).toBeNull()
    }
    expect(screen.queryByText(/streak 4 days/)).toBeNull()
    // The weeks have no focus column, the days no focus time.
    expect(screen.queryByRole('columnheader', { name: 'Focused' })).toBeNull()
    expect(screen.queryByText('1h 35m')).toBeNull()
    const day = document.querySelector('[data-day="2026-12-01"]')!
    expect(day.getAttribute('aria-label')).toMatch(/4 of 5 done$/)
    expect(day.getAttribute('title')).not.toMatch(/focus/)
    // Four tiles, two columns at every width (no three-column gap); the rest is still there.
    const tiles = document.querySelector('[data-profile-tiles]')!
    expect(tiles.children).toHaveLength(4)
    expect(tiles.className).not.toMatch(/grid-cols-3/)
    for (const kept of ['Tasks done', 'Planning streak', 'Days planned', 'Plan done']) expect(screen.getByText(kept, { selector: 'div' })).toBeInTheDocument()
    expect(screen.getByText('Day plans')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Weeks' })).toBeInTheDocument()
  })

  it('without Focus and with nothing yet: no "Start focusing"', () => {
    state.off = ['focus']
    state.stats = { ...stats, focus: { ...stats.focus, sessions: 0, heatmap: series(7).map((d) => ({ ...d, value: 0 })) }, tasks: { ...stats.tasks, completed: 0 }, plans: { ...stats.plans, days_planned: 0 } }
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByText('Nothing to count yet')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Start focusing' })).toBeNull()
    expect(screen.queryByText(/focus session/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Plan your day' })).toBeInTheDocument()
  })

  it('with nothing yet: start focusing or plan your day', () => {
    state.stats = { ...stats, focus: { ...stats.focus, sessions: 0, heatmap: series(7).map((d) => ({ ...d, value: 0 })) }, tasks: { ...stats.tasks, completed: 0 }, plans: { ...stats.plans, days_planned: 0 } }
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByText('Nothing to count yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Plan your day' })).toHaveAttribute('href', '/home?plan=form')
    expect(screen.getByRole('link', { name: 'Start focusing' })).toHaveAttribute('href', '/focus')
  })
})
