import { useEffect, useLayoutEffect, useRef } from 'react'
import { type KeyCombo, matchesShortcut, SHORTCUTS, type ShortcutId } from '@/features/shortcuts/registry'

/** True when the key press is meant for a text field (or anything editable). */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  const type = (target as HTMLInputElement).type
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(type)
}

interface Options {
  enabled?: boolean
  /** Leave the browser's own handling of the key alone (e.g. Ctrl+V, so a paste still happens). */
  keepDefault?: boolean
  /** For shortcuts with Ctrl/⌘: false skips them while you type in a field. Default true. */
  whileTyping?: boolean
  /** A single key that also works while you type and while a dialog is open (Esc while dictating). */
  anywhere?: boolean
}

/**
 * Reacts to a shortcut from the list in features/shortcuts/registry.ts, which also
 * feeds the shortcut sheet. The keys come from that list, never from here.
 *
 * A single key (Space, E, R, Esc, ?) does nothing while you type in a field or while a
 * dialog or menu is open. One with Ctrl/⌘ works anywhere, also while typing (unless
 * `whileTyping: false`).
 *
 *   useShortcut('home.edit', () => setEditing((x) => !x))
 */
export function useShortcut(id: ShortcutId, run: (e: KeyboardEvent) => void, options: Options | boolean = {}) {
  const { enabled = true, keepDefault = false, whileTyping = true, anywhere = false } = typeof options === 'boolean' ? { enabled: options } : options
  const latest = useRef({ run, keepDefault, whileTyping, anywhere })
  useLayoutEffect(() => {
    latest.current = { run, keepDefault, whileTyping, anywhere }
  })
  useEffect(() => {
    if (!enabled) return
    const s = SHORTCUTS[id]
    const withModifier = s.keys.some((k) => ('mod' in k && k.mod) || ('alt' in k && k.alt))
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !matchesShortcut(s, e)) return
      if (withModifier) {
        if (!latest.current.whileTyping && isTyping(e.target)) return
      } else if (!latest.current.anywhere) {
        if (isTyping(e.target)) return
        if (document.querySelector('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')) return
        // A focused button or switch handles Space and Enter itself.
        if ((e.key === ' ' || e.key === 'Enter') && e.target instanceof HTMLElement && e.target.closest('button, [role="button"], a, [role="slider"], [role="tab"], [role="radio"]')) return
      }
      if (!latest.current.keepDefault) e.preventDefault()
      latest.current.run(e)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, id])
}

/** Two presses of a key within this many milliseconds are a double press. */
export const DOUBLE_PRESS_MS = 500

type PressEvent = Pick<KeyboardEvent, 'type' | 'key' | 'repeat' | 'timeStamp' | 'getModifierState'>

/**
 * Counts the presses of a key and says when one is the second of a quick pair. Caps Lock
 * is different: macOS sends only a key-down when it turns on and only a key-up when it
 * turns off, so there a press is a change of its on/off state, seen on either event.
 */
export function doublePressDetector(windowMs = DOUBLE_PRESS_MS): (e: PressEvent) => boolean {
  let last = -Infinity
  let lock: boolean | null = null
  return (e) => {
    if (e.repeat) return false
    let pressed: boolean
    if (e.key === 'CapsLock') {
      const on = e.getModifierState('CapsLock')
      // The first event seen is a press; after that, only a change of state is.
      pressed = lock === null || on !== lock
      lock = on
    } else {
      pressed = e.type === 'keydown'
    }
    if (!pressed) return false
    if (e.timeStamp - last <= windowMs) {
      last = -Infinity // a third press starts a new pair
      return true
    }
    last = e.timeStamp
    return false
  }
}

/**
 * Reacts to a key pressed twice in quick succession (Caps Lock twice: dictation). Works
 * everywhere, also while you type and in dialogs; the key itself still does what it does.
 */
export function useDoublePress(id: ShortcutId, run: () => void, enabled = true) {
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  useEffect(() => {
    if (!enabled) return
    const s = SHORTCUTS[id]
    const detect = doublePressDetector()
    const onKey = (e: KeyboardEvent) => {
      if (matchesShortcut(s, e) && detect(e)) latest.current()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  }, [enabled, id])
}

/** How long after the first key of a sequence (G) the second may come. */
export const SEQUENCE_MS = 1500

type SequencePress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'timeStamp'>

/**
 * Follows two-key sequences (`then` in the registry: G then T). Each press goes in; the
 * answer is the shortcut the press completes, or null. A press with Ctrl, ⌘ or Alt, or a
 * second key that completes nothing, lets go of the first.
 */
export function sequenceDetector(ids: readonly ShortcutId[], windowMs = SEQUENCE_MS): (e: SequencePress) => ShortcutId | null {
  const combos = ids.flatMap((id) => {
    const keys: readonly KeyCombo[] = SHORTCUTS[id].keys
    return keys.filter((k) => k.then).map((k) => ({ id, first: k.key.toLowerCase(), then: (k.then ?? '').toLowerCase() }))
  })
  let armed: { key: string; at: number } | null = null
  return (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) {
      // Shift alone (for a capital) keeps the sequence going.
      if (e.key !== 'Shift') armed = null
      return null
    }
    const key = e.key.toLowerCase()
    if (armed && e.timeStamp - armed.at <= windowMs) {
      const first = armed.key
      armed = null
      const hit = combos.find((c) => c.first === first && c.then === key)
      if (hit) return hit.id
    }
    armed = combos.some((c) => c.first === key) ? { key, at: e.timeStamp } : null
    return null
  }
}

/**
 * Reacts to the two-key sequences among `ids` (G then a letter). Like single keys, they
 * do nothing while you type in a field or while a dialog or menu is open. The completing
 * key goes to nobody else (a page's own single-key shortcut on it doesn't fire too).
 */
export function useKeySequences(ids: readonly ShortcutId[], run: (id: ShortcutId) => void, enabled = true) {
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  const key = ids.join(' ')
  useEffect(() => {
    if (!enabled) return
    const detect = sequenceDetector(key.split(' ') as ShortcutId[])
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || isTyping(e.target)) return
      if (document.querySelector('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]')) return
      const hit = detect(e)
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      latest.current(hit)
    }
    // Capture: before the pages' own listeners, so the completing key is not theirs too.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [enabled, key])
}
