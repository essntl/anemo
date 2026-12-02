import { describe, expect, it } from 'vitest'
import { DEFAULT_NAVIGATION, isOffAddress, movePage, normalizeNavigation, normalizePhoneTabs, pageAt, phoneTabChoices, setPhoneTab, placeOf, shiftPage, type Navigation } from './navigation'

describe('normalizeNavigation', () => {
  it('is the default until something is saved', () => {
    expect(normalizeNavigation(undefined)).toEqual(DEFAULT_NAVIGATION)
  })

  it('puts a page that is in no list under More', () => {
    const nav = normalizeNavigation({ pinned: ['home', 'music'], more: ['tasks'], off: ['focus'] })
    // Chats (a page since spec 28) joins a choice saved before, on the rail.
    expect(nav.pinned).toEqual(['home', 'chats', 'music'])
    expect(nav.off).toEqual(['focus'])
    expect(nav.more.slice(0, 2)).toEqual(['tasks', 'notifications'])
    expect([...nav.pinned, ...nav.more, ...nav.off].sort()).toEqual([...DEFAULT_NAVIGATION.pinned, ...DEFAULT_NAVIGATION.more].sort())
  })

  it('drops unknown pages and repeats, and never has Home or the Inbox off', () => {
    const saved = { pinned: ['home', 'home', 'casino'], more: ['tasks'], off: ['notifications', 'tasks', 'music'] } as unknown as Navigation
    const nav = normalizeNavigation(saved)
    expect(nav.pinned).toEqual(['home', 'chats'])
    // Off wins over a second place; the Inbox comes back under More.
    expect(nav.off).toEqual(['tasks', 'music'])
    expect(nav.more).toContain('notifications')
    expect(nav.more).not.toContain('tasks')
  })
})

describe('Chats and the phone tabs (spec 28)', () => {
  it('puts Chats right after the Inbox in a choice saved before it was a page', () => {
    expect(normalizeNavigation({ pinned: ['home', 'notifications', 'tasks'], more: [], off: [] }).pinned).toEqual(['home', 'notifications', 'chats', 'tasks'])
    // Where it was put since, it stays.
    expect(normalizeNavigation({ pinned: ['home'], more: ['chats'], off: [] }).more[0]).toBe('chats')
  })

  it('never turns Chats off', () => {
    expect(normalizeNavigation({ pinned: ['home'], more: [], off: ['chats'] } as unknown as Navigation).off).toEqual([])
  })

  it('keeps four phone tabs, each once, with More among them', () => {
    expect(normalizePhoneTabs(undefined, [])).toEqual(['home', 'chats', 'tasks', 'more'])
    expect(normalizePhoneTabs(['music', 'home', 'more', 'calendar'], [])).toEqual(['music', 'home', 'more', 'calendar'])
    // Repeats and unknown ones go, short lists are filled from the defaults.
    expect(normalizePhoneTabs(['home', 'home', 'casino', 'more'], [])).toEqual(['home', 'more', 'chats', 'tasks'])
    // Without More, the last tab becomes More.
    expect(normalizePhoneTabs(['home', 'chats', 'tasks', 'calendar'], [])).toEqual(['home', 'chats', 'tasks', 'more'])
    // A page that is off is no tab.
    expect(normalizePhoneTabs(['home', 'tasks', 'chats', 'more'], ['tasks'])).toEqual(['home', 'chats', 'more', 'notifications'])
  })

  it('takes a page off the phone tabs when it is turned off', () => {
    const nav = movePage(DEFAULT_NAVIGATION, 'tasks', 'off')
    expect(nav.phone_tabs).not.toContain('tasks')
    expect(nav.phone_tabs).toHaveLength(4)
    expect(nav.phone_tabs).toContain('more')
  })

  it('knows a conversation belongs to Chats', () => {
    expect(pageAt('/c/123')).toBe('chats')
    expect(pageAt('/chats')).toBe('chats')
  })
})

describe('moving pages', () => {
  it('moves a page to the end of another list', () => {
    const nav = movePage(DEFAULT_NAVIGATION, 'music', 'pinned')
    expect(nav.pinned.at(-1)).toBe('music')
    expect(nav.more).not.toContain('music')
    expect(placeOf(movePage(nav, 'music', 'off'), 'music')).toBe('off')
  })

  it('does not turn Home or the Inbox off', () => {
    expect(movePage(DEFAULT_NAVIGATION, 'home', 'off')).toBe(DEFAULT_NAVIGATION)
    expect(placeOf(movePage(DEFAULT_NAVIGATION, 'notifications', 'more'), 'notifications')).toBe('more')
  })

  it('shifts a page within its list, and stops at the ends', () => {
    expect(shiftPage(DEFAULT_NAVIGATION, 'tasks', -1).pinned.slice(0, 4)).toEqual(['home', 'notifications', 'tasks', 'chats'])
    expect(shiftPage(DEFAULT_NAVIGATION, 'home', -1)).toBe(DEFAULT_NAVIGATION)
    expect(shiftPage(DEFAULT_NAVIGATION, 'activity', 1)).toBe(DEFAULT_NAVIGATION)
  })
})

describe('addresses', () => {
  it('knows which page an address belongs to', () => {
    expect(pageAt('/runs/abc')).toBe('runs')
    expect(pageAt('/code/0195a0c4-7b1e-7000-8000-000000000001')).toBe('code')
    expect(pageAt('/profile')).toBeUndefined() // your own page, of no switchable page
    expect(pageAt('/settings/focus')).toBeUndefined()
    expect(pageAt('/musical')).toBeUndefined()
  })

  it('says when an address is of a page that is off', () => {
    expect(isOffAddress('/music', ['music'])).toBe(true)
    expect(isOffAddress('/focus?x=1', ['focus'])).toBe(true)
    expect(isOffAddress('/profile?range=week', ['focus'])).toBe(false)
    expect(isOffAddress('/tasks', ['music'])).toBe(false)
    expect(isOffAddress('/c/123', ['music'])).toBe(false)
  })
})

describe('choosing the phone tabs', () => {
  const tabs = DEFAULT_NAVIGATION.phone_tabs // home, chats, tasks, more

  it('puts a page into a slot', () => {
    expect(setPhoneTab(tabs, 2, 'calendar')).toEqual(['home', 'chats', 'calendar', 'more'])
  })

  it('swaps a tab that is already in another slot, so none is there twice', () => {
    expect(setPhoneTab(tabs, 0, 'tasks')).toEqual(['tasks', 'chats', 'home', 'more'])
    // More moves, by a swap.
    expect(setPhoneTab(tabs, 1, 'more')).toEqual(['home', 'more', 'tasks', 'chats'])
    expect(setPhoneTab(tabs, 3, 'home')).toEqual(['more', 'chats', 'tasks', 'home'])
  })

  it('never lets More go', () => {
    expect(setPhoneTab(tabs, 3, 'calendar')).toEqual(tabs)
    expect(setPhoneTab(tabs, 3, 'more')).toEqual(tabs)
  })

  it('offers the pages that are on, and More; the slot of More only the other tabs', () => {
    const nav = movePage(DEFAULT_NAVIGATION, 'music', 'off')
    expect(phoneTabChoices(nav, 0)).toContain('calendar')
    expect(phoneTabChoices(nav, 0)).toContain('more')
    expect(phoneTabChoices(nav, 0)).not.toContain('music')
    expect(phoneTabChoices(nav, 3)).toEqual(['home', 'chats', 'tasks', 'more'])
  })
})
