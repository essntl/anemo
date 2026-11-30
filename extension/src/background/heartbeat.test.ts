import { afterEach, describe, expect, it, vi } from 'vitest'
import { HEARTBEAT, heartbeat, needsHeartbeat } from './heartbeat'

function fakeAlarms() {
  const alarms = new Map<string, { periodInMinutes?: number }>()
  vi.stubGlobal('chrome', {
    alarms: {
      get: async (name: string) => alarms.get(name),
      create: async (name: string, info: { periodInMinutes?: number }) => void alarms.set(name, info),
      clear: async (name: string) => alarms.delete(name),
    },
  })
  return alarms
}

describe('the heartbeat alarm', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('runs only while the stream is down and waiting to retry', () => {
    expect(needsHeartbeat('connected')).toBe(false)
    expect(needsHeartbeat('waiting')).toBe(true)
    expect(needsHeartbeat('connecting')).toBe(true)
    // Signed out or refused: nothing to reconnect to.
    expect(needsHeartbeat('unauthorized')).toBe(false)
    expect(needsHeartbeat('stopped')).toBe(false)
  })

  it('is set once while down and cleared when connected', async () => {
    const alarms = fakeAlarms()
    await heartbeat(true)
    await heartbeat(true)
    expect(alarms.get(HEARTBEAT)).toEqual({ periodInMinutes: 1 })
    await heartbeat(false)
    expect(alarms.has(HEARTBEAT)).toBe(false)
  })
})
