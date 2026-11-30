import { useCallback, useState } from 'react'

/**
 * `useState` that this device remembers (localStorage, JSON): a filter or view chosen on a
 * page is there again when you come back (spec 30 §1). `key` starts with `anemo.`; a value
 * that can't be read (or isn't `valid`) is `initial`.
 */
export function useStoredState<T>(key: string, initial: T, valid: (value: unknown) => value is T = (v): v is T => v !== undefined): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw === null) return initial
      const parsed: unknown = JSON.parse(raw)
      return valid(parsed) ? parsed : initial
    } catch {
      return initial
    }
  })
  const set = useCallback((next: T) => {
    setValue(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // no storage: kept until the page is left
    }
  }, [key])
  return [value, set]
}
