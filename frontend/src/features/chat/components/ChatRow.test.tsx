import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TimeLeft } from './ChatRow'

describe('a temporary chat’s time left in the Chats panel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 10, 30, 12, 0, 0))
  })
  afterEach(() => vi.useRealTimers())

  it('counts from now when its five minutes start again, not from the last tick of its clock', () => {
    const inFive = () => new Date(Date.now() + 5 * 60_000).toISOString()
    const { rerender } = render(<TimeLeft expiresAt={inFive()} />)
    expect(screen.getByText('5m')).toBeInTheDocument()
    // Ten seconds on (the clock ticks every 15 s), the chat is answered: five minutes again.
    act(() => void vi.setSystemTime(Date.now() + 10_000))
    rerender(<TimeLeft expiresAt={inFive()} />)
    expect(screen.getByText('5m')).toBeInTheDocument()
  })
})
