import { fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { Override } from './api'

const state = vi.hoisted(() => ({ list: [] as unknown[], added: [] as unknown[], removed: [] as unknown[] }))
vi.mock('./api', () => ({
  useOverrides: () => ({ data: state.list, isSuccess: true }),
  useAddOverride: () => ({ isPending: false, mutate: (body: unknown, opts?: { onSuccess?: () => void }) => { state.added.push(body); opts?.onSuccess?.() } }),
  useRemoveOverride: () => ({ isPending: false, variables: undefined, mutate: (id: unknown) => state.removed.push(id) }),
}))

const { ScheduleChangeDialog } = await import('./ScheduleChangeDialog')

const override = (over: Partial<Override>): Override => ({ id: 'o1', start: '2026-12-03', end: '2026-12-03', time: null, ...over })

beforeEach(() => {
  stubMatchMedia()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 1, 9, 0))
  state.list = []
  state.added = []
  state.removed = []
})

describe('the change sheet', () => {
  it('sets another time for one day', () => {
    renderWithProviders(<ScheduleChangeDialog open onOpenChange={() => {}} />)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-02' } })
    fireEvent.change(screen.getByLabelText('Planning time'), { target: { value: '09:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save the time' }))
    expect(state.added).toEqual([{ start: '2026-12-02', end: null, time: '09:30' }])
  })

  it('skips a range of days', () => {
    renderWithProviders(<ScheduleChangeDialog open onOpenChange={() => {}} />)
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-24' } })
    fireEvent.change(screen.getByLabelText('Until (optional)'), { target: { value: '2026-12-27' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Skip' }))
    expect(screen.getByText(/don’t break your streak/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Skip these days' }))
    expect(state.added).toEqual([{ start: '2026-12-24', end: '2026-12-27', time: null }])
  })

  it('lists the changes coming up, each with a remove button', () => {
    state.list = [override({}), override({ id: 'o2', start: '2026-12-24', end: '2026-12-27' }), override({ id: 'o3', start: '2026-12-05', end: '2026-12-05', time: '10:00' })]
    renderWithProviders(<ScheduleChangeDialog open onOpenChange={() => {}} />)
    const items = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(items[0]).toMatch(/skipped/)
    expect(items[1]).toMatch(/–.*skipped/)
    expect(items[2]).toMatch(/at 10:00/)
    fireEvent.click(screen.getAllByRole('button', { name: /^Remove/ })[1])
    expect(state.removed).toEqual(['o2'])
  })

  it('says when there is none', () => {
    renderWithProviders(<ScheduleChangeDialog open onOpenChange={() => {}} />)
    expect(screen.getByText('None: the weekly times apply.')).toBeInTheDocument()
  })
})
