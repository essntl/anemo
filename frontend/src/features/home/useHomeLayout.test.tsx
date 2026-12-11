import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/* frontend-5: a layout change made just before leaving Home must still be saved. */
const puts = vi.hoisted(() => ({ bodies: [] as unknown[] }))

vi.mock('@/api/client', () => ({
  api: { PUT: async (_path: string, init: { body: unknown }) => { puts.bodies.push(init.body); return { data: init.body } } },
  unwrap: (r: { data: unknown }) => r.data,
}))
vi.mock('@/hooks/useMediaQuery', () => ({ DESKTOP: 'desktop', useMediaQuery: () => true }))
vi.mock('@/features/settings/api', async () => {
  const { useQuery } = await import('@tanstack/react-query')
  return {
    settingsKey: ['settings'],
    useSettings: () => useQuery({ queryKey: ['settings'], queryFn: () => new Promise(() => {}) }),
  }
})

const { useHomeLayout } = await import('./useHomeLayout')

describe('the Home layout', () => {
  beforeEach(() => { puts.bodies.length = 0 })
  it('undo restores the raw layout and leaves changes on another screen intact', async () => {
    const qc = new QueryClient()
    qc.setQueryData(['settings'], { home: { layout: [], mobile_layout: [] } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const view = renderHook(() => useHomeLayout(undefined, true), { wrapper })
    act(() => view.result.current.update((layout) => layout.slice().reverse()))
    expect(view.result.current.canUndo).toBe(true)
    const mobile_layout = [{ id: 'running' }]
    qc.setQueryData(['settings'], { home: { layout: view.result.current.layout, mobile_layout } })
    act(() => view.result.current.undo())
    expect(view.result.current.canUndo).toBe(false)
    view.unmount()
    expect(puts.bodies).toEqual([{ layout: [], mobile_layout }])
  })
  it('undo treats a drag across multiple cards as one edit, then clears on Done', () => {
    const qc = new QueryClient()
    qc.setQueryData(['settings'], { home: { layout: [], mobile_layout: [] } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const view = renderHook((editing) => useHomeLayout(undefined, editing), { wrapper, initialProps: true })
    const gesture = Symbol()
    act(() => {
      view.result.current.update((layout) => layout.slice().reverse(), gesture)
      view.result.current.update((layout) => layout.slice(1), gesture)
    })
    act(() => view.result.current.undo())
    expect(view.result.current.canUndo).toBe(false)
    expect(qc.getQueryData(['settings'])).toEqual({ home: { layout: [], mobile_layout: [] } })
    act(() => view.result.current.update((layout) => layout.slice().reverse()))
    view.rerender(false)
    expect(view.result.current.canUndo).toBe(false)
    view.unmount()
  })
  it('is saved when Home is left right after a change', async () => {
    vi.useFakeTimers()
    const qc = new QueryClient()
    qc.setQueryData(['settings'], { home: { layout: [], mobile_layout: [] } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const view = renderHook(() => useHomeLayout(), { wrapper })
    act(() => view.result.current.update((layout) => layout.map((w, i) => (i === 0 ? { ...w, hidden: true } : w))))
    view.unmount() // before the half-second pause is over
    await vi.advanceTimersByTimeAsync(0)
    expect(puts.bodies).toHaveLength(1)
    vi.useRealTimers()
  })
})
