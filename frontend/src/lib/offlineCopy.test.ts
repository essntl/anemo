import 'fake-indexeddb/auto'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearOfflineCopy, flushCaptures, keepOfflineCopy, MAX_AGE_MS, offlineCopyOn, offlineCopySavedAt, queueCapture, queuedCaptures,
  restoreOfflineCopy, setOfflineCopy,
} from './offlineCopy'

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

beforeEach(async () => {
  localStorage.clear()
  await clearOfflineCopy()
})

afterEach(() => vi.useRealTimers())

describe('the offline copy (spec 43)', () => {
  it('is off by default: nothing is kept or restored', async () => {
    expect(offlineCopyOn()).toBe(false)
    const qc = client()
    qc.setQueryData(['tasks'], [{ id: 't1' }])
    keepOfflineCopy(qc)
    qc.setQueryData(['tasks'], [{ id: 't2' }])
    expect(await offlineCopySavedAt()).toBeNull()
    expect(await restoreOfflineCopy(client())).toBe(false)
  })

  it('when on, keeps the cache and brings it back on the next start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await setOfflineCopy(true)
    const qc = client()
    keepOfflineCopy(qc)
    qc.setQueryData(['tasks'], [{ id: 't1', title: 'Call the bank' }])
    await vi.advanceTimersByTimeAsync(2100)
    vi.useRealTimers()
    await vi.waitFor(async () => expect(await offlineCopySavedAt()).not.toBeNull())
    const next = client()
    expect(await restoreOfflineCopy(next)).toBe(true)
    expect(next.getQueryData(['tasks'])).toEqual([{ id: 't1', title: 'Call the bank' }])
    // Too old: not used.
    expect(await restoreOfflineCopy(client(), Date.now() + MAX_AGE_MS + 1)).toBe(false)
  })

  it('switching it off deletes the copy and the queue', async () => {
    await setOfflineCopy(true)
    await queueCapture('task', { title: 'Offline thought' })
    expect(await queuedCaptures()).toHaveLength(1)
    await setOfflineCopy(false)
    expect(offlineCopyOn()).toBe(false)
    expect(await queuedCaptures()).toEqual([])
  })

  it('sends queued captures in order, drops refused ones, and keeps the rest when offline again', async () => {
    await setOfflineCopy(true)
    for (const title of ['one', 'two', 'three', 'four']) await queueCapture('task', { title })
    const results: Record<string, 'sent' | 'refused' | 'offline'> = { one: 'sent', two: 'refused', three: 'offline' }
    const seen: string[] = []
    const sent = await flushCaptures(async (item) => {
      seen.push(String(item.body.title))
      return results[String(item.body.title)] ?? 'sent'
    })
    expect(sent).toBe(1)
    expect(seen).toEqual(['one', 'two', 'three'])
    expect((await queuedCaptures()).map((q) => q.body.title)).toEqual(['three', 'four'])
  })
})
