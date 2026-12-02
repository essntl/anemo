import { fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/pluginFixtures'

const state = vi.hoisted(() => ({ handoff: null as unknown, handed: 0 }))
vi.mock('./api', async (real) => ({
  ...(await real<object>()),
  useHandoff: () => ({ data: state.handoff }),
  useHandOver: () => ({ isPending: false, mutate: () => { state.handed += 1 } }),
}))

const { HandoffPanel } = await import('./HandoffPanel')
const run = (over: object) => ({ run_id: 'r1', status: 'running', conversation_id: 'c1', waiting_for_you: false, outcome: null, started_at: '2026-12-02T08:00:00Z', ended_at: null, ...over })

beforeEach(() => {
  state.handoff = null
  state.handed = 0
})

describe('Hand to Anemo', () => {
  it('offers the button on an open task', () => {
    renderWithProviders(<HandoffPanel taskId="t1" open />)
    fireEvent.click(screen.getByRole('button', { name: 'Hand to Anemo' }))
    expect(state.handed).toBe(1)
  })

  it('shows the run as it goes: working, waiting for you, finished', () => {
    state.handoff = run({})
    const { unmount } = renderWithProviders(<HandoffPanel taskId="t1" open />)
    expect(screen.getByTestId('handoff-state')).toHaveTextContent('Anemo is working on it')
    expect(screen.queryByRole('button', { name: /Hand to Anemo/ })).toBeNull()
    unmount()
    state.handoff = run({ status: 'waiting_approval', waiting_for_you: true })
    const second = renderWithProviders(<HandoffPanel taskId="t1" open />)
    expect(screen.getByRole('link', { name: 'Answer in the chat' })).toHaveAttribute('href', '/c/c1')
    second.unmount()
    state.handoff = run({ status: 'completed', outcome: 'Agenda drafted in documents/offsite.md.', ended_at: '2026-12-02T08:10:00Z' })
    renderWithProviders(<HandoffPanel taskId="t1" open />)
    expect(screen.getByTestId('handoff-state')).toHaveTextContent('Anemo finished: review it')
    expect(screen.getByText('Agenda drafted in documents/offsite.md.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hand to Anemo again' })).toBeInTheDocument()
  })
})
