import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { PlanForm } from './api'

const state = vi.hoisted(() => ({ form: undefined as unknown, sent: [] as unknown[], texts: [] as unknown[] }))
const mutation = (into: unknown[]) => ({
  isPending: false,
  mutate: (body: unknown, opts?: { onSuccess?: () => void }) => {
    into.push(body)
    opts?.onSuccess?.()
  },
})
vi.mock('./api', () => ({
  usePlanForm: (enabled: boolean) => ({ data: enabled ? state.form : undefined, isLoading: false }),
  usePlanToday: () => mutation(state.sent),
  useReplan: () => mutation(state.texts),
  useAddNote: () => mutation(state.texts),
  useOverrides: () => ({ data: [], isSuccess: true }),
  useAddOverride: () => mutation([]),
  useRemoveOverride: () => mutation([]),
}))

const { DayPlanBoxes } = await import('./DayPlanBoxes')
const { openPlanBox, useDayPlanBox } = await import('./dayPlanStore')

const form: PlanForm = {
  day: '2026-11-30',
  events: [{ title: 'Dentist', start: '13:00', end: '14:00', all_day: false }],
  hours: [{ start: '13:00', end: '14:00', busy: true }],
  tasks: [
    { id: 'a', title: 'Left one', project_id: null, due_date: null, due_time: null, priority: 0, overdue: false, leftover: true },
    { id: 'b', title: 'Late one', project_id: null, due_date: '2026-11-20', due_time: null, priority: 0, overdue: true, leftover: false },
    { id: 'c', title: 'Someday', project_id: null, due_date: null, due_time: null, priority: 0, overdue: false, leftover: false },
  ],
}

beforeEach(() => {
  stubMatchMedia()
  state.form = form
  state.sent = []
  state.texts = []
  useDayPlanBox.setState({ open: null, opened: 0 })
})

describe('the "Plan your day" sheet', () => {
  it('starts from the calendar, marks leftovers and overdue tasks, and picks nothing', async () => {
    renderWithProviders(<DayPlanBoxes />)
    act(() => openPlanBox('form'))
    expect(await screen.findByRole('dialog', { name: 'Plan your day' })).toBeInTheDocument()
    expect(screen.getByText(/From your calendar:/)).toHaveTextContent('Dentist 13:00–14:00')
    expect(screen.getByLabelText('From')).toHaveValue('13:00')
    expect(screen.getByText('left from yesterday')).toBeInTheDocument()
    expect(screen.getByText('Overdue')).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox').every((c) => !(c as HTMLInputElement).checked)).toBe(true)
  })

  it('sends what was filled in, then closes', async () => {
    renderWithProviders(<DayPlanBoxes />)
    act(() => openPlanBox('form'))
    await screen.findByRole('dialog')
    fireEvent.change(screen.getByRole('textbox', { name: 'What’s on today?' }), { target: { value: 'School run at 8' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'Priority 1' }), { target: { value: 'Report' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add a priority' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Late one/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Plan my day' }))
    expect(state.sent).toEqual([
      { text: 'School run at 8', priorities: ['Report'], hours: [{ start: '13:00', end: '14:00', busy: true }], task_ids: ['b'] },
    ])
    await waitFor(() => expect(useDayPlanBox.getState().open).toBeNull())
  })

  it('opens empty again', async () => {
    renderWithProviders(<DayPlanBoxes />)
    act(() => openPlanBox('replan'))
    const box = await screen.findByRole('textbox', { name: 'What changed?' })
    fireEvent.change(box, { target: { value: 'The bank is closed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Re-plan' }))
    expect(state.texts).toEqual(['The bank is closed'])
    act(() => openPlanBox('replan'))
    expect(await screen.findByRole('textbox', { name: 'What changed?' })).toHaveValue('')
  })

  it('adds a note', async () => {
    renderWithProviders(<DayPlanBoxes />)
    act(() => openPlanBox('note'))
    fireEvent.change(await screen.findByRole('textbox', { name: 'A note about today' }), { target: { value: 'Tired but fine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }))
    expect(state.texts).toEqual(['Tired but fine'])
  })
})
