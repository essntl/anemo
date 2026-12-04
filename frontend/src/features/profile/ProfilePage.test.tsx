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
const { ProfilePage } = await import('./ProfilePage')

const series = (n: number) => Array.from({ length: n }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, value: i }))
const stats = {
  start: '2026-11-26', end: '2026-12-02', timezone: 'UTC',
  focus: { total_minutes: 250, sessions: 9, completed: 8, cut_short: 1, daily_average_minutes: 35.7, current_streak: 4, longest_streak: 12, by_day: series(7), heatmap: series(7), by_hour: Array(24).fill(0) },
  tasks: { completed_by_day: series(7), created: 6, completed: 11, overdue_now: 2, top_by_focus: [] },
  projects: [],
  agents: { runs_by_day: series(7), runs: 0, documents_by_agents: 0, documents_by_you: 0 },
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
  it('shows the focus and tasks stat tiles', () => {
    renderWithProviders(<ProfilePage />, '/profile')
    expect(within(tile('Focused')).getByText(/9 sessions · streak 4 days/)).toBeInTheDocument()
    expect(within(tile('Tasks done')).getByText('11')).toBeInTheDocument()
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

  it('without Focus (switched off) leaves every focus part out and keeps Tasks done', () => {
    state.off = ['focus']
    renderWithProviders(<ProfilePage />, '/profile')
    for (const gone of ['Focused', 'Daily average']) expect(screen.queryByText(gone, { selector: 'div' })).toBeNull()
    for (const gone of ['Focus per day', 'Focus per week', 'Top tasks by focus', 'When you focus', 'Sessions', 'Last 6 months']) {
      expect(screen.queryByRole('heading', { name: gone })).toBeNull()
    }
    expect(screen.queryByText(/streak 4 days/)).toBeNull()
    const tiles = document.querySelector('[data-profile-tiles]')!
    expect(tiles.children).toHaveLength(1)
    expect(tiles.className).not.toMatch(/grid-cols-3/)
    expect(screen.getByText('Tasks done', { selector: 'div' })).toBeInTheDocument()
  })

  it('without Focus and with nothing yet: no "Start focusing"', () => {
    state.off = ['focus']
    state.stats = { ...stats, focus: { ...stats.focus, sessions: 0, heatmap: series(7).map((d) => ({ ...d, value: 0 })) }, tasks: { ...stats.tasks, completed: 0 } }
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByText('Nothing to count yet')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Start focusing' })).toBeNull()
    expect(screen.queryByText(/focus session/)).toBeNull()
  })

  it('with nothing yet: offers Start focusing', () => {
    state.stats = { ...stats, focus: { ...stats.focus, sessions: 0, heatmap: series(7).map((d) => ({ ...d, value: 0 })) }, tasks: { ...stats.tasks, completed: 0 } }
    renderWithProviders(<ProfilePage />, '/profile')
    expect(screen.getByText('Nothing to count yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Start focusing' })).toHaveAttribute('href', '/focus')
  })
})
