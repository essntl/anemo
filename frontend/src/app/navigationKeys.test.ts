import { describe, expect, it } from 'vitest'
import { DEFAULT_NAVIGATION, movePage } from '@/features/settings/navigation'
import { matchesShortcut, type Shortcut, SHORTCUTS, type ShortcutId } from '@/features/shortcuts/registry'
import { sequenceDetector, SEQUENCE_MS } from '@/hooks/useShortcut'
import { useLastPlaces } from './lastPlaces'
import { GOTO_IDS, gotoAddress, hereNow, pinnedAddress } from './navigationKeys'

const press = (key: string, timeStamp: number, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey', boolean>> = {}) =>
  ({ key, timeStamp, ctrlKey: false, metaKey: false, altKey: false, ...mods })

describe('G then a letter', () => {
  it('has the letters of the spec', () => {
    const letters = Object.fromEntries(GOTO_IDS.map((id) => [(SHORTCUTS[id] as Shortcut).keys[0].then, id.slice(5)]))
    expect(letters).toEqual({
      h: 'home', i: 'notifications', m: 'chats', t: 'tasks', c: 'calendar', d: 'documents', f: 'files', p: 'projects',
      k: 'code', a: 'automations', r: 'runs', l: 'agents', y: 'memory', v: 'activity', o: 'focus', u: 'music', s: 'settings',
    })
  })

  it('completes on the second key, within the window', () => {
    const detect = sequenceDetector(GOTO_IDS)
    expect(detect(press('g', 0))).toBeNull()
    expect(detect(press('t', 400))).toBe('goto.tasks')
    // Once done, the letter alone does nothing.
    expect(detect(press('t', 500))).toBeNull()
  })

  it('lets go after 1.5 s', () => {
    const detect = sequenceDetector(GOTO_IDS)
    detect(press('g', 0))
    expect(detect(press('t', SEQUENCE_MS + 1))).toBeNull()
  })

  it('takes a capital, and ignores a key with Ctrl, ⌘ or Alt', () => {
    const detect = sequenceDetector(GOTO_IDS)
    detect(press('G', 0))
    expect(detect(press('Shift', 10))).toBeNull()
    expect(detect(press('D', 20))).toBe('goto.documents')
    detect(press('g', 100))
    expect(detect(press('t', 200, { ctrlKey: true }))).toBeNull()
    expect(detect(press('t', 300))).toBeNull()
  })

  it('a letter that completes nothing lets go, and G again starts over', () => {
    const detect = sequenceDetector(GOTO_IDS)
    detect(press('g', 0))
    expect(detect(press('x', 10))).toBeNull()
    expect(detect(press('t', 20))).toBeNull()
    detect(press('g', 30))
    expect(detect(press('g', 40))).toBeNull()
    expect(detect(press('k', 50))).toBe('goto.code')
  })

  it('is never a single key press', () => {
    for (const id of GOTO_IDS) expect(matchesShortcut(SHORTCUTS[id], press('g', 0) as never)).toBe(false)
  })

  it('leads to the page, and nowhere for a page that is off', () => {
    expect(gotoAddress('goto.tasks', DEFAULT_NAVIGATION)).toBe('/tasks')
    expect(gotoAddress('goto.chats', DEFAULT_NAVIGATION)).toBe('/chats')
    expect(gotoAddress('goto.settings', DEFAULT_NAVIGATION)).toBe('/settings')
    expect(gotoAddress('goto.music', movePage(DEFAULT_NAVIGATION, 'music', 'off'))).toBeNull()
    expect(gotoAddress('app.search' as ShortcutId, DEFAULT_NAVIGATION)).toBeNull()
  })
})

describe('G then a letter and Ctrl+digit reopen where you were, as the rail does', () => {
  const places = { chats: '/c/42', documents: '/documents/d1' }
  it('G M from Docs while a chat was open last: that chat; G M in a chat: the chat list', () => {
    expect(gotoAddress('goto.chats', DEFAULT_NAVIGATION, { pathname: '/documents/d1', places })).toBe('/c/42')
    expect(gotoAddress('goto.chats', DEFAULT_NAVIGATION, { pathname: '/c/42', places })).toBe('/chats')
    expect(gotoAddress('goto.documents', DEFAULT_NAVIGATION, { pathname: '/c/42', places })).toBe('/documents/d1')
    // Never been there: its list.
    expect(gotoAddress('goto.tasks', DEFAULT_NAVIGATION, { pathname: '/c/42', places })).toBe('/tasks')
  })

  it('reads where you are from the address, which is ahead of the page drawn right after G D', () => {
    // G D then G M at once (e2e goto-keys): the address is /documents while the chat is still
    // drawn; G M must lead back to the chat, not to the list.
    useLastPlaces.setState({ places })
    window.history.pushState(null, '', '/documents')
    try {
      expect(hereNow()).toEqual({ pathname: '/documents', places })
      expect(gotoAddress('goto.chats', DEFAULT_NAVIGATION, hereNow())).toBe('/c/42')
    } finally {
      window.history.pushState(null, '', '/')
      useLastPlaces.setState({ places: {} })
    }
  })

  it('Ctrl+3 (Chats on the rail) the same', () => {
    expect(pinnedAddress('3', DEFAULT_NAVIGATION, { pathname: '/documents/d1', places })).toBe('/c/42')
    expect(pinnedAddress('3', DEFAULT_NAVIGATION, { pathname: '/c/42', places })).toBe('/chats')
  })
})

describe('Ctrl and a digit', () => {
  it('matches Ctrl or ⌘ with 1 to 9, and not a digit alone', () => {
    const s = SHORTCUTS['app.pinned']
    expect(matchesShortcut(s, { key: '1', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(true)
    expect(matchesShortcut(s, { key: '9', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })).toBe(true)
    expect(matchesShortcut(s, { key: '0', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(false)
    expect(matchesShortcut(s, { key: '3', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(false)
  })

  it('opens the rail places in their order, and nothing past the last', () => {
    // Home, Inbox, Chats, Tasks, Calendar, Documents, Code
    expect(pinnedAddress('1', DEFAULT_NAVIGATION)).toBe('/home')
    expect(pinnedAddress('3', DEFAULT_NAVIGATION)).toBe('/chats')
    expect(pinnedAddress('7', DEFAULT_NAVIGATION)).toBe('/code')
    expect(pinnedAddress('8', DEFAULT_NAVIGATION)).toBeNull()
    const moved = movePage(DEFAULT_NAVIGATION, 'music', 'pinned')
    expect(pinnedAddress('8', moved)).toBe('/music')
  })
})
