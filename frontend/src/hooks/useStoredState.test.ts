import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { useStoredState } from './useStoredState'

const isBool = (v: unknown): v is boolean => typeof v === 'boolean'

beforeEach(() => localStorage.clear())

describe('useStoredState (spec 30)', () => {
  it('starts from what this device kept, and keeps what is set', () => {
    const first = renderHook(() => useStoredState('anemo.test.flag', false, isBool))
    expect(first.result.current[0]).toBe(false)
    act(() => first.result.current[1](true))
    expect(first.result.current[0]).toBe(true)
    expect(localStorage.getItem('anemo.test.flag')).toBe('true')
    // Coming back: as it was left.
    expect(renderHook(() => useStoredState('anemo.test.flag', false, isBool)).result.current[0]).toBe(true)
  })

  it('ignores what it cannot use', () => {
    localStorage.setItem('anemo.test.flag', '"yes"')
    expect(renderHook(() => useStoredState('anemo.test.flag', false, isBool)).result.current[0]).toBe(false)
    localStorage.setItem('anemo.test.flag', '{broken')
    expect(renderHook(() => useStoredState('anemo.test.flag', false, isBool)).result.current[0]).toBe(false)
  })
})
