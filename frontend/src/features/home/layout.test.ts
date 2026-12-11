import { describe, expect, it } from 'vitest'
import { STARTERS, starterLayout, DEFAULT_LAYOUT, layoutFor, moveWidget, normalizeLayout, patchWidget, PHONE_FIRST, phoneOrder, type PluginWidget, resetLayout, resizeWidget, WIDGET_IDS, type WidgetLayout, widgetAvailable, widgetName } from './layout'

describe('home layout', () => {
  it('applies each starter without losing hidden widgets or their configuration', () => {
    const layout = normalizeLayout([{ id: 'board', w: 3, h: 2, options: { tag: 'weekly' } }])
    for (const starter of STARTERS) {
      const result = starterLayout(layout, starter.widgets)
      expect(result.filter((w) => !w.hidden).map((w) => w.id)).toEqual(starter.widgets)
      expect(result).toHaveLength(layout.length)
      expect(result.find((w) => w.id === 'board')?.options).toEqual({ tag: 'weekly' })
    }
    expect(layout[0].id).toBe('board')
  })

  it('fills an empty or broken layout with the defaults', () => {
    for (const saved of [[], null, 'nonsense', [{ nope: 1 }]]) {
      const out = normalizeLayout(saved)
      expect(out.map((w) => w.id)).toEqual(DEFAULT_LAYOUT.map((w) => w.id))
    }
    expect(normalizeLayout([]).find((w) => w.id === 'briefing')?.hidden).toBe(true)
  })

  it('keeps extra widgets in the tray by default and respects saved visibility', () => {
    for (const id of ['music', 'board', 'tasks', 'week']) {
      expect(normalizeLayout([]).find((w) => w.id === id)?.hidden).toBe(true)
      const saved = [{ id, w: 1, h: 1, hidden: false }]
      expect(normalizeLayout(saved)[0]).toMatchObject({ id, hidden: false })
    }
  })

  it('keeps the saved order and sizes, drops unknown and repeated widgets, adds new ones at the end', () => {
    const saved = [
      { id: 'music', w: 3, h: 2 },
      { id: 'habits', w: 1, h: 1 }, // a widget that no longer exists
      { id: 'focus', w: 9, h: 0, hidden: true },
      { id: 'music', w: 1, h: 1 },
    ]
    const out = normalizeLayout(saved)
    expect(out.slice(0, 2)).toEqual([
      { id: 'music', w: 3, h: 2, hidden: false, pinned: false, options: {}, grid: null },
      { id: 'focus', w: 3, h: 1, hidden: true, pinned: false, options: {}, grid: null },
    ])
    expect(out.map((w) => w.id).sort()).toEqual([...WIDGET_IDS].sort())
    expect(out).toHaveLength(WIDGET_IDS.length)
  })

  it('puts the daily note after Today: in the default layout, and in layouts saved before it existed', () => {
    const ids = (l: { id: string }[]) => l.map((w) => w.id)
    expect(ids(normalizeLayout([])).slice(0, 4)).toEqual(['daily_brief', 'today', 'daily', 'focus'])
    const saved = [
      { id: 'music', w: 1, h: 1 },
      { id: 'today', w: 2, h: 1, hidden: true },
      { id: 'focus', w: 1, h: 2 },
    ]
    expect(ids(normalizeLayout(saved)).slice(0, 4)).toEqual(['music', 'today', 'daily', 'focus'])
    expect(normalizeLayout(saved).find((w) => w.id === 'daily')).toMatchObject({ w: 1, h: 2, hidden: false })
    // Without Today it goes at the end, like any widget added later.
    expect(ids(normalizeLayout([{ id: 'music', w: 1, h: 1 }])).at(-1)).toBe('continue') // the last default
    expect(ids(normalizeLayout([{ id: 'music', w: 1, h: 1 }]))).toContain('daily')
    // Once saved, it stays where the user put it.
    expect(ids(normalizeLayout([{ id: 'daily', w: 1, h: 1 }, { id: 'today', w: 1, h: 1 }])).slice(0, 2)).toEqual(['daily', 'today'])
  })

  it('keeps widget options', () => {
    const out = normalizeLayout([{ id: 'briefing', w: 1, h: 2, options: { automation_id: 'a1' } }])
    expect(out[0].options).toEqual({ automation_id: 'a1' })
  })

  it('moves, resizes and changes widgets without touching the original', () => {
    const base = normalizeLayout([])
    const moved = moveWidget(base, 'music', 0)
    expect(moved[0].id).toBe('music')
    expect(base[0].id).toBe('daily_brief')
    expect(moveWidget(base, 'daily_brief', 0)).toBe(base)
    expect(moveWidget(base, 'daily_brief', 99).at(-1)?.id).toBe('daily_brief')

    const bigger = resizeWidget(base, 'music', 5, 2)
    expect(bigger.find((w) => w.id === 'music')).toMatchObject({ w: 3, h: 2 })
    expect(resizeWidget(base, 'music', 1, 1)).toBe(base)

    expect(patchWidget(base, 'needs', { pinned: true }).find((w) => w.id === 'needs')?.pinned).toBe(true)
  })

  it('gives phones their own layout, which follows the wider one (in the phone order) until it is set', () => {
    const wide = [{ id: 'music', w: 2, h: 1 }, { id: 'upcoming', w: 1, h: 1, hidden: true }, { id: 'focus', w: 1, h: 2 }, { id: 'today', w: 1, h: 1 }]
    const phone = [{ id: 'focus', w: 1, h: 1 }]
    // Wider screens: as saved (the missing widgets after).
    expect(ids(layoutFor({ layout: wide }, false)).slice(0, 4)).toEqual(['music', 'upcoming', 'focus', 'today'])
    // A phone that has no layout of its own: what matters today first, then the rest as on wider screens.
    for (const home of [{ layout: wide }, { layout: wide, mobile_layout: [] }]) {
      const l = layoutFor(home, true)
      expect(ids(l).slice(0, 9)).toEqual(['needs', 'daily_brief', 'today', 'running', 'continue', 'daily', 'upcoming', 'music', 'focus'])
      // What is hidden and how big stay as on wider screens.
      expect(l.find((w) => w.id === 'upcoming')?.hidden).toBe(true)
      expect(l.find((w) => w.id === 'music')).toMatchObject({ w: 2, h: 1 })
    }
    // Its own layout, once it has one.
    expect(layoutFor({ layout: wide, mobile_layout: phone }, true)[0].id).toBe('focus')
    expect(layoutFor({ layout: wide, mobile_layout: phone }, false)[0].id).toBe('music')
    expect(ids(layoutFor(undefined, true))).toEqual(ids(phoneOrder(normalizeLayout(DEFAULT_LAYOUT))))
  })

  it('puts the phone order first and keeps the rest in place', () => {
    const l = normalizeLayout(DEFAULT_LAYOUT)
    const ordered = phoneOrder(l)
    expect(ids(ordered).slice(0, PHONE_FIRST.length)).toEqual([...PHONE_FIRST])
    expect(ids(ordered).slice(PHONE_FIRST.length)).toEqual(ids(l).filter((id) => !(PHONE_FIRST as readonly string[]).includes(id)))
    expect(ordered).toHaveLength(l.length)
    expect(ids(ordered).slice(0, 7)).toEqual(['needs', 'daily_brief', 'today', 'running', 'continue', 'daily', 'upcoming'])
    // Reset: wider screens get the default order, phones the phone order.
    expect(ids(resetLayout([], false))).toEqual(ids(l))
    expect(ids(resetLayout([], true))).toEqual(ids(ordered))
  })
})

const ids = (l: WidgetLayout[]) => l.map((w) => w.id)

describe('widgetAvailable', () => {
  it('drops the widgets of a page that is turned off', async () => {
    const { widgetAvailable } = await import('./layout')
    expect(widgetAvailable('music', ['music'])).toBe(false)
    expect(widgetAvailable('week', ['focus'])).toBe(false)
    expect(widgetAvailable('focus', ['music'])).toBe(true)
    // Today shows tasks and events: it stays while one of the two is on.
    expect(widgetAvailable('today', ['tasks'])).toBe(true)
    expect(widgetAvailable('today', ['tasks', 'calendar'])).toBe(false)
    // Not tied to a page that can be turned off.
    expect(widgetAvailable('ask', ['tasks', 'calendar', 'music', 'focus'])).toBe(true)
  })
})

describe('plugin widgets on Home', () => {
  const departures: PluginWidget = { id: 'plugin:artem.ruter/departures', name: 'Next departures', sizes: { min: [1, 1], default: [2, 1], max: [2, 2] } }

  it('adds a new plugin widget hidden, at its default size, so it waits in the tray', () => {
    const out = normalizeLayout([], [departures])
    expect(out.find((w) => w.id === departures.id)).toEqual({ id: departures.id, w: 2, h: 1, hidden: true, pinned: false, options: {}, grid: null })
  })

  it('keeps a saved plugin widget while its plugin is off or loading, and clamps it to its sizes', () => {
    const saved = [{ id: departures.id, w: 3, h: 3 }]
    expect(normalizeLayout(saved).find((w) => w.id === departures.id)).toMatchObject({ w: 3, h: 3, hidden: false })
    expect(normalizeLayout(saved, [departures]).find((w) => w.id === departures.id)).toMatchObject({ w: 2, h: 2 })
    expect(resizeWidget(normalizeLayout(saved, [departures]), departures.id, 1, 3, [departures]).find((w) => w.id === departures.id)).toMatchObject({ w: 1, h: 2 })
  })

  it('names a plugin widget by its title', () => {
    expect(widgetName(departures.id, [departures])).toBe('Next departures')
    expect(widgetName('music')).toBe('Music')
  })
})

describe('Daily Brief', () => {
  it('is visible at the top of the default layout and drops retired plan widget', () => {
    const l = normalizeLayout([{ id: 'plan', w: 1, h: 2 }])
    expect(l.map((w) => String(w.id))).not.toContain('plan')
    expect(l.find((w) => w.id === 'daily_brief')).toMatchObject({ hidden: false, w: 1, h: 2 })
  })
})

describe('Running and Continue', () => {
  it('are at the end of the default layout, shown', () => {
    expect(DEFAULT_LAYOUT.slice(-2)).toEqual([{ id: 'running', w: 1, h: 1 }, { id: 'continue', w: 1, h: 1 }])
  })

  it('join a layout saved before they existed, at the end', () => {
    const l = normalizeLayout([{ id: 'focus', w: 1, h: 2 }, { id: 'today', w: 1, h: 1 }])
    expect(ids(l).slice(-2)).toEqual(['running', 'continue'])
    expect(l.find((w) => w.id === 'running')?.hidden).toBe(false)
  })

  it('Running leaves Home with the Code page; Continue stays (Chats is always on)', () => {
    expect(widgetAvailable('running', ['code'])).toBe(false)
    expect(widgetAvailable('running', [])).toBe(true)
    expect(widgetAvailable('continue', ['code', 'tasks'])).toBe(true)
    expect(widgetName('running')).toBe('Running')
    expect(widgetName('continue')).toBe('Continue')
  })
})
