import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { PlanForm } from './api'

const state = vi.hoisted(() => ({ form: undefined as unknown, sent: [] as unknown[], texts: [] as unknown[], drafts: [] as unknown[], applied: [] as unknown[] }))
const mutation = (into: unknown[], answer?: unknown) => ({
  isPending: false,
  mutate: (body: unknown, opts?: { onSuccess?: (data: unknown) => void }) => {
    into.push(body)
    opts?.onSuccess?.(answer)
  },
})
const draft = vi.hoisted(() => ({
  day: '2026-11-30',
  items: [
    { task_id: 'b', title: 'Late one', start: '09:00', end: '09:30', minutes: 30, estimated: false, rest_minutes: 0 },
    { task_id: 'a', title: 'Left one', start: '09:40', end: '11:10', minutes: 90, estimated: true, rest_minutes: 30 },
  ],
  left_out: [{ task_id: 'c', title: 'Someday', minutes: 30 }],
  free_minutes: 420,
  planned_minutes: 120,
}))
vi.mock('./api', () => ({
  usePlanForm: (enabled: boolean) => ({ data: enabled ? state.form : undefined, isLoading: false }),
  usePlanToday: () => mutation(state.sent),
  useReplan: () => mutation(state.texts),
  useAddNote: () => mutation(state.texts),
  useDraft: () => mutation(state.drafts, draft),
  useApplyDraft: () => mutation(state.applied),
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
  state.drafts = []
  state.applied = []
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

  it('drafts without Anemo, shows the blocks, and applies the draft', async () => {
    renderWithProviders(<DayPlanBoxes />)
    act(() => openPlanBox('form'))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('checkbox', { name: /Late one/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Draft without Anemo' }))
    expect(state.drafts).toEqual([{ hours: [{ start: '13:00', end: '14:00', busy: true }], task_ids: ['b'] }])
    const preview = await screen.findByTestId('day-plan-draft')
    expect(preview).toHaveTextContent('09:00–09:30')
    expect(preview).toHaveTextContent('No estimate: 30 minutes assumed.')
    expect(preview).toHaveTextContent('30 min left for another day.')
    expect(preview).toHaveTextContent('No room for 1 task')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByTestId('day-plan-draft')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Draft without Anemo' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    expect(state.applied).toEqual([draft])
    expect(state.sent).toEqual([])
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
