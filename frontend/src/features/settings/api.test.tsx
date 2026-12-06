import { type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { type AllSettings, settingsKey, useSaveSection } from './api'

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  get: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  api: { PUT: mocks.put, GET: mocks.get },
  unwrap: <T,>(res: { data?: T; error?: unknown }) => {
    if (res.error) throw res.error
    return res.data as T
  },
}))

function harness(initial: Partial<AllSettings> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  qc.setQueryData(settingsKey, {
    setup: { status: 'new', step: 'provider' },
    focus: { focus_minutes: 25 },
    ...initial,
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return { qc, wrapper }
}

describe('useSaveSection', () => {
  beforeEach(() => {
    mocks.put.mockReset()
    mocks.get.mockReset()
    mocks.get.mockResolvedValue({ data: { setup: { status: 'new', step: 'you' } } })
  })

  it('serialises rapid saves to the same section so an older PUT cannot overwrite a newer one', async () => {
    const first = deferred<{ data: AllSettings['setup'] }>()
    const second = deferred<{ data: AllSettings['setup'] }>()
    mocks.put.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { qc, wrapper } = harness()
    const { result } = renderHook(() => useSaveSection('setup'), { wrapper })

    act(() => {
      result.current.mutate({ status: 'new', step: 'models' })
      result.current.mutate({ status: 'new', step: 'you' })
    })

    // The cache updates optimistically to the latest value, while only the first PUT is in flight.
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1))
    expect(mocks.put).toHaveBeenNthCalledWith(1, '/api/settings/setup', { body: { status: 'new', step: 'models' } })
    expect(qc.getQueryData<AllSettings>(settingsKey)?.setup).toEqual({ status: 'new', step: 'you' })

    // Finishing the first PUT starts the second PUT strictly afterwards.
    await act(async () => {
      first.resolve({ data: { status: 'new', step: 'models' } })
      await Promise.resolve()
    })
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(2))
    expect(mocks.put).toHaveBeenNthCalledWith(2, '/api/settings/setup', { body: { status: 'new', step: 'you' } })

    await act(async () => {
      second.resolve({ data: { status: 'new', step: 'you' } })
      await Promise.resolve()
    })
    await waitFor(() => expect(qc.isMutating()).toBe(0))
  })

  it('lets saves to different sections run concurrently', async () => {
    const first = deferred<{ data: AllSettings['setup'] }>()
    const second = deferred<{ data: AllSettings['focus'] }>()
    mocks.put.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { wrapper } = harness()
    const { result } = renderHook(
      () => ({ setup: useSaveSection('setup'), focus: useSaveSection('focus') }),
      { wrapper },
    )

    act(() => {
      result.current.setup.mutate({ status: 'new', step: 'models' })
      result.current.focus.mutate({ focus_minutes: 50 } as AllSettings['focus'])
    })

    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(2))
  })

  it('rolls back on error when no newer save is pending, but keeps newer optimistic state when one is queued', async () => {
    const first = deferred<{ data?: AllSettings['setup']; error?: unknown }>()
    const second = deferred<{ data?: AllSettings['setup']; error?: unknown }>()
    mocks.put.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const { qc, wrapper } = harness()
    const { result } = renderHook(() => useSaveSection('setup'), { wrapper })

    act(() => {
      result.current.mutate({ status: 'new', step: 'models' })
      result.current.mutate({ status: 'new', step: 'you' })
    })
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1))

    // First fails while second is queued: keep optimistic "you" and let second proceed.
    await act(async () => {
      first.resolve({ error: new Error('boom') })
      await Promise.resolve()
    })
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(2))
    expect(qc.getQueryData<AllSettings>(settingsKey)?.setup).toEqual({ status: 'new', step: 'you' })

    // Second succeeds and settles cleanly.
    await act(async () => {
      second.resolve({ data: { status: 'new', step: 'you' } })
      await Promise.resolve()
    })
    await waitFor(() => expect(qc.isMutating()).toBe(0))

    // A lone failed save restores the previous cached value.
    const third = deferred<{ data?: AllSettings['setup']; error?: unknown }>()
    mocks.put.mockReturnValueOnce(third.promise)
    act(() => {
      result.current.mutate({ status: 'new', step: 'parts' })
    })
    await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(3))
    expect(qc.getQueryData<AllSettings>(settingsKey)?.setup).toEqual({ status: 'new', step: 'parts' })

    await act(async () => {
      third.resolve({ error: new Error('network') })
      await Promise.resolve()
    })
    await waitFor(() => expect(qc.isMutating()).toBe(0))
    expect(qc.getQueryData<AllSettings>(settingsKey)?.setup).toEqual({ status: 'new', step: 'you' })
  })
})
