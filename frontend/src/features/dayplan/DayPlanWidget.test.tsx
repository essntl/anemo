import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { DayPlan, PlanItem } from './api'

const state = vi.hoisted(() => ({ plan: undefined as unknown, tasks: [] as unknown[], toggled: [] as unknown[], focused: [] as unknown[] }))
vi.mock('./api', () => ({ dayPlanKey: ['day-plan'], useDayPlan: () => ({ data: state.plan }) }))
vi.mock('@/features/tasks/api', () => ({ useTasks: () => ({ data: state.tasks, isSuccess: true, dataUpdatedAt: 1 }) }))
vi.mock('@/features/tasks/useToggleDone', () => ({ useToggleDone: () => ({ toggle: (task: unknown) => state.toggled.push(task) }) }))
vi.mock('@/features/focus/focusOnTask', () => ({ useFocusOnTask: () => (task: unknown) => state.focused.push(task) }))

const { DayPlanWidget } = await import('./DayPlanWidget')
const { useDayPlanBox } = await import('./dayPlanStore')

const item = (title: string, start: string | null, end: string | null, done = false): PlanItem => ({
  task_id: `t-${title}`, title, status: done ? 'done' : 'todo', done, start, end, project_id: null, focus_minutes: 0, created_for_plan: false,
})
const plan = (over: Partial<DayPlan> = {}): DayPlan => ({
  day: '2026-11-30', enabled: true, day_on: true, state: 'none', busy: null, error: null, input: null, items: [],
  document_id: null, midpoint: null, checkin_sent_at: null, log_at: null, note_at: null, leftovers: 0, next_prompt: null, ...over,
})
const show = () => renderWithProviders(<div className="flex flex-col"><DayPlanWidget item={{ id: 'plan', w: 1, h: 3 }} /></div>)

beforeEach(() => {
  stubMatchMedia()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 30, 9, 30))
  state.plan = plan()
  state.tasks = []
  state.toggled = []
  state.focused = []
  useDayPlanBox.setState({ open: null, opened: 0 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the Day plan widget', () => {
  it('offers "Plan today" before planning, with yesterday’s leftovers', () => {
    state.plan = plan({ leftovers: 2 })
    show()
    expect(screen.getByText('2 tasks left from yesterday')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Plan today' }))
    expect(useDayPlanBox.getState().open).toBe('form')
  })

  it('says it is planning while the run works', () => {
    state.plan = plan({ state: 'planning', busy: 'plan' })
    show()
    expect(screen.getByRole('status')).toHaveTextContent('Planning…')
    expect(screen.queryByRole('button', { name: 'Plan today' })).toBeNull()
  })

  it('shows why planning failed and lets you try again', () => {
    state.plan = plan({ state: 'failed', error: 'No model' })
    show()
    expect(screen.getByText('Planning failed: No model')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('shows the timeline with the task going on, the now-line and the to-do list', () => {
    const report = item('Report', '09:00', '10:00')
    const call = item('Call', '11:00', null)
    const plants = item('Plants', null, null)
    state.plan = plan({ state: 'planned', items: [report, call, plants], document_id: 'd1' })
    state.tasks = [{ id: 't-Report', title: 'Report', status: 'todo' }, { id: 't-Plants', title: 'Plants', status: 'todo', due_date: null }]
    show()
    const timeline = screen.getByRole('list', { name: 'Timeline' })
    const rows = within(timeline).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Report'), expect.stringContaining('Call')])
    expect(rows[0]).toHaveAttribute('data-current', 'true')
    // Inside a task there is no separate now-line: the row shows how far it is.
    expect(within(timeline).queryByLabelText(/^Now,/)).toBeNull()
    expect(within(screen.getByRole('list', { name: 'To do' })).getByText('Plants')).toBeInTheDocument()
    expect(screen.getByText('0 of 3 done')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the day document' })).toHaveAttribute('href', '/documents/d1')
  })

  it('puts the now-line between tasks', () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10, 30))
    state.plan = plan({ state: 'planned', items: [item('Report', '09:00', '10:00'), item('Call', '11:00', null)] })
    show()
    const rows = within(screen.getByRole('list', { name: 'Timeline' })).getAllByRole('listitem')
    expect(rows.map((r) => r.getAttribute('aria-label') ?? r.textContent?.slice(0, 10))).toEqual([
      expect.stringContaining('09:00'),
      'Now, 10:30',
      expect.stringContaining('11:00'),
    ])
  })

  it('ticks a task off and starts focus on it', () => {
    state.plan = plan({ state: 'planned', items: [item('Report', '09:00', '10:00')] })
    state.tasks = [{ id: 't-Report', title: 'Report', status: 'todo' }]
    show()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Complete “Report”' }))
    expect(state.toggled).toEqual([state.tasks[0]])
    fireEvent.click(screen.getByRole('button', { name: 'Start focus on “Report”' }))
    expect(state.focused).toEqual([{ id: 't-Report', title: 'Report' }])
  })

  it('re-plans, and offers a note once the log is written', () => {
    state.plan = plan({ state: 'planned', items: [item('Report', '09:00', '10:00', true)], log_at: '2026-11-30T22:00:00Z' })
    show()
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Re-plan' })))
    expect(useDayPlanBox.getState().open).toBe('replan')
    fireEvent.click(screen.getByRole('button', { name: 'Add a note about today' }))
    expect(useDayPlanBox.getState().open).toBe('note')
    // A finished task has no "Start focus".
    expect(screen.queryByRole('button', { name: /Start focus/ })).toBeNull()
  })
})
