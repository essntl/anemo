import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppEvents } from './useAppEvents'

/** Enough of EventSource for the hook: listeners, and a way to fire them. */
class FakeSource extends EventTarget {
  static last: FakeSource | null = null
  constructor() {
    super()
    FakeSource.last = this
  }
  close() {}
}

describe('useAppEvents', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('refetches what is on screen when the stream comes back after a drop (audit B3)', () => {
    vi.stubGlobal('EventSource', FakeSource)
    const qc = new QueryClient()
    const invalidate = vi.spyOn(qc, 'invalidateQueries')
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter><QueryClientProvider client={qc}>{children}</QueryClientProvider></MemoryRouter>
    )
    renderHook(() => useAppEvents(), { wrapper })
    const source = FakeSource.last!
    act(() => void source.dispatchEvent(new Event('open')))
    // The first open is the start: nothing to catch up on.
    expect(invalidate).not.toHaveBeenCalled()
    act(() => void source.dispatchEvent(new Event('open')))
    expect(invalidate).toHaveBeenCalledWith({ refetchType: 'active' })
  })
})
