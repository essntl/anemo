import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stubMatchMedia } from '@/test/pluginFixtures'
import { blurAllowed, resetBatteryForTests, resolvePower, slower, useCharging, usePowerAttributes } from './power'

describe('resolvePower', () => {
  it('follows the battery in auto', () => {
    expect(resolvePower('auto', true, false)).toBe('full')
    expect(resolvePower('auto', false, false)).toBe('saver')
    // A phone on a charger can use full power too.
    expect(resolvePower('auto', true, true)).toBe('full')
  })

  it('guesses from the pointer where the browser can\'t tell', () => {
    expect(resolvePower('auto', null, false)).toBe('full')
    expect(resolvePower('auto', null, true)).toBe('saver')
  })

  it('keeps a fixed choice whatever the battery says', () => {
    expect(resolvePower('saver', true, false)).toBe('saver')
    expect(resolvePower('full', false, true)).toBe('full')
  })
})

describe('blurAllowed', () => {
  it('needs glass, its blur switch and full power', () => {
    expect(blurAllowed({ glass: true, glass_blur: true }, 'full')).toBe(true)
    expect(blurAllowed({ glass: true, glass_blur: true }, 'saver')).toBe(false)
    expect(blurAllowed({ glass: true, glass_blur: false }, 'full')).toBe(false)
    expect(blurAllowed({ glass: false, glass_blur: true }, 'full')).toBe(false)
  })
})

stubMatchMedia(() => false)

class FakeBattery extends EventTarget {
  charging: boolean
  constructor(charging: boolean) {
    super()
    this.charging = charging
  }
  unplug() {
    this.charging = false
    this.dispatchEvent(new Event('chargingchange'))
  }
}

describe('the battery', () => {
  afterEach(() => {
    resetBatteryForTests()
    delete (navigator as { getBattery?: unknown }).getBattery
    vi.restoreAllMocks()
  })

  it('switches to saver when unplugged, and says so on <html>', async () => {
    const battery = new FakeBattery(true)
    Object.defineProperty(navigator, 'getBattery', { configurable: true, value: () => Promise.resolve(battery) })
    const { result } = renderHook(() => usePowerAttributes({ glass: true, glass_blur: true, power_mode: 'auto' }))
    await act(async () => undefined)
    expect(result.current).toBe('full')
    expect(document.documentElement.dataset.power).toBe('full')
    expect(document.documentElement.dataset.blur).toBe('on')
    expect(slower(1000)).toBe(1000)

    act(() => battery.unplug())
    expect(result.current).toBe('saver')
    expect(document.documentElement.dataset.power).toBe('saver')
    expect(document.documentElement.dataset.blur).toBe('off')
    expect(slower(1000)).toBe(4000)
  })

  it('is unknown without the Battery API', () => {
    const { result } = renderHook(() => useCharging())
    expect(result.current).toBeNull()
  })
})
