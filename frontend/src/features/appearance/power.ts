/**
 * Power mode (Settings > Appearance > Power use): how much power the look may use on
 * this device. The setting follows you to every device, but what it means is worked out
 * here, in the browser, from this device's battery:
 *
 * - "auto": Saver on battery, Full when plugged in. Where the browser can't tell
 *   (navigator.getBattery is Chromium-only), Full with a mouse, Saver on touch devices.
 * - "saver" / "full": always that.
 *
 * Saver turns off the blur behind glass, the moving background, endless decorative
 * animations, and makes background refreshes slower (`slower()`). It shows on <html> as
 * data-power='saver'|'full'; data-blur='on' is set only when the blur may be drawn.
 * Why these cost power: docs/perf/power.md.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useThemeStore } from '@/features/settings/theme'
import type { Appearance } from './apply'
import { REDUCED_MOTION, useAttended, usePageVisible } from './motion'

export type PowerSetting = Appearance['power_mode']
export type Power = 'saver' | 'full'

export const COARSE = '(pointer: coarse)'

/**
 * What the setting means on this device. `charging` is null when the browser can't tell;
 * `coarse` is true on a device whose main pointer is a finger (a phone or a tablet).
 */
export function resolvePower(setting: PowerSetting, charging: boolean | null, coarse: boolean): Power {
  if (setting !== 'auto') return setting
  if (charging !== null) return charging ? 'full' : 'saver'
  return coarse ? 'saver' : 'full'
}

/** May the blur behind glass be drawn? Only with glass, its Blur switch, and Full power. */
export function blurAllowed(a: Pick<Appearance, 'glass' | 'glass_blur'>, power: Power): boolean {
  return a.glass && a.glass_blur && power === 'full'
}

// ---- The battery ------------------------------------------------------------------------

interface BatteryLike extends EventTarget {
  charging: boolean
}
type NavigatorWithBattery = Navigator & { getBattery?: () => Promise<BatteryLike> }

/** null: unknown (no Battery API, or not answered yet). A desktop without a battery says charging. */
let charging: boolean | null = null
let started = false
const listeners = new Set<() => void>()

function startBattery() {
  if (started) return
  started = true
  const nav = navigator as NavigatorWithBattery
  if (typeof nav.getBattery !== 'function') return
  nav
    .getBattery()
    .then((battery) => {
      const update = () => {
        charging = battery.charging
        listeners.forEach((l) => l())
      }
      // The event, not a timer: the browser tells us when the charger is plugged in or out.
      battery.addEventListener('chargingchange', update)
      update()
    })
    .catch(() => undefined)
}

function subscribeBattery(onChange: () => void) {
  startBattery()
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

/** Charging (true), on battery (false) or unknown (null). */
export function useCharging(): boolean | null {
  return useSyncExternalStore(subscribeBattery, () => charging)
}

/** For tests: forget what the battery said. */
export function resetBatteryForTests() {
  charging = null
  started = false
  listeners.clear()
}

// ---- The mode in effect -------------------------------------------------------------------

let current: Power = 'full'

/** The power mode in effect now, for code outside React (e.g. a refetch interval). */
export function currentPower(): Power {
  return current
}

/**
 * A background refresh interval for the power mode: Saver waits four times as long.
 * Use it as `refetchInterval: () => slower(30_000)`, so the value is read on each refetch.
 */
export function slower(ms: number): number {
  return current === 'saver' ? ms * 4 : ms
}

/** The power mode in effect on this device for a setting. */
export function usePower(setting: PowerSetting): Power {
  const coarse = useMediaQuery(COARSE)
  return resolvePower(setting, useCharging(), coarse)
}

/** The power mode in effect on this device for your setting ('saver' or 'full'). */
export function usePowerMode(): Power {
  return usePower(useThemeStore((s) => s.power_mode))
}

/**
 * May decoration move now? Not with reduced motion, in Saver, in a hidden tab, or while
 * nobody is looking (unfocused for 30 s, no input for 2 min). For anything that animates
 * without end only to look nice; a functional indicator uses its static or stepped form
 * instead (docs/perf/power.md).
 */
export function useDecorationMoves(): boolean {
  const reduced = useMediaQuery(REDUCED_MOTION)
  const power = usePowerMode()
  const visible = usePageVisible()
  const attended = useAttended()
  return !reduced && power === 'full' && visible && attended
}

/**
 * Keeps html[data-power] and html[data-blur] up to date (mounted once, in the app layout).
 * CSS reads them; currentPower() and slower() read the same value.
 */
export function usePowerAttributes(a: Pick<Appearance, 'glass' | 'glass_blur' | 'power_mode'>): Power {
  const power = usePower(a.power_mode)
  const blur = blurAllowed(a, power)
  useEffect(() => {
    current = power
    const root = document.documentElement
    root.dataset.power = power
    root.dataset.blur = blur ? 'on' : 'off'
  }, [power, blur])
  return power
}
