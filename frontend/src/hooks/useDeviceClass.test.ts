import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDeviceClass } from './useDeviceClass'

/** A window of this width: `(min-width: Npx)` queries match up to it. */
function windowOf(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    return { matches: min ? width >= Number(min[1]) : false, media: query, addEventListener: () => {}, removeEventListener: () => {} }
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('useDeviceClass', () => {
  it.each([
    [390, 'phone', false],
    [767, 'phone', false],
    [768, 'tablet', false],
    [820, 'tablet', false],
    [1023, 'tablet', false],
    [1024, 'tablet', true],
    [1180, 'tablet', true],
    [1279, 'tablet', true],
    [1280, 'desktop', true],
    [2560, 'desktop', true],
  ] as const)('a %ipx window is a %s (panel beside the page: %s)', (width, device, wide) => {
    windowOf(width)
    expect(renderHook(() => useDeviceClass()).result.current).toEqual({ device, wide })
  })
})
