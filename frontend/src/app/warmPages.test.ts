import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPageWarmer, useWarmPages, warmPage } from './warmPages'

afterEach(() => {
  vi.useRealTimers()
  setPageWarmer(() => {})
})

describe('warming pages before they are opened', () => {
  it('loads a page by its path, whatever its query', () => {
    const warm = vi.fn()
    setPageWarmer(warm)
    warmPage('/tasks?view=board')
    expect(warm).toHaveBeenCalledWith('/tasks')
  })

  it('warms the places one at a time once the app has settled, and stops when it goes away', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestIdleCallback', (fn: () => void) => window.setTimeout(fn, 50))
    const warm = vi.fn()
    setPageWarmer(warm)
    const { unmount } = renderHook(() => useWarmPages(['/home', '/tasks', '/calendar']))
    expect(warm).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1500 + 50)
    expect(warm.mock.calls.map((c) => c[0])).toEqual(['/home'])
    vi.advanceTimersByTime(50)
    expect(warm.mock.calls.map((c) => c[0])).toEqual(['/home', '/tasks'])
    unmount()
    vi.advanceTimersByTime(500)
    expect(warm.mock.calls.map((c) => c[0])).toEqual(['/home', '/tasks'])
    vi.unstubAllGlobals()
  })
})
