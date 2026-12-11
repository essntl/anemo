/**
 * The Home page layout: which widgets, in what order, how big. Stored on the server
 * (Settings section `home`): `layout` for wider screens and `mobile_layout` for
 * phones, which show one column (see useHomeLayout) and put what matters today first
 * (phoneOrder) until Home is arranged on a phone.
 *
 * `normalizeLayout` keeps a saved layout usable as widgets are added to or removed
 * from the app: unknown widgets are dropped, missing ones are added (with their
 * default size, at the end, or next to a related widget for those in ADDED_AFTER),
 * sizes are clamped, duplicates removed.
 *
 * Plugins add widgets too (`home.widget`, docs/specs/27-plugin-platform-gaps.md §1): their
 * ids are `plugin:<plugin id>/<ui id>`. A plugin widget the layout doesn't have yet is added
 * hidden, so it waits in "Add a widget" until the user puts it on Home. A saved plugin
 * widget is kept even while its plugin is off or still loading (it is just not shown), so
 * switching a plugin off and on again keeps its place.
 */
import { msg, t } from '@/lib/i18n'

export const WIDGET_IDS = ['daily_brief', 'focus', 'today', 'daily', 'music', 'needs', 'week', 'tasks', 'ask', 'documents', 'upcoming', 'briefing', 'board', 'running', 'continue'] as const
export type BuiltinWidgetId = (typeof WIDGET_IDS)[number]
/** A plugin's Home widget: `plugin:<plugin id>/<ui id>`. */
export type PluginWidgetId = `plugin:${string}`
export type WidgetId = BuiltinWidgetId | PluginWidgetId

export const isPluginWidget = (id: string): id is PluginWidgetId => id.startsWith('plugin:')

/** [columns, rows] in Home's slots. */
export type Span = [number, number]

/** What Home needs to know of a plugin's widget (from the plugin contributions). */
export interface PluginWidget {
  id: PluginWidgetId
  name: string
  sizes: { min: Span; default: Span; max: Span }
}

export interface WidgetLayout {
  id: WidgetId
  /** Columns spanned, 1–3 (capped by the screen's columns). */
  w: number
  /** Rows spanned, 1–3. */
  h: number
  hidden?: boolean
  /** "Needs you" shows even when there is nothing (otherwise it hides itself). */
  pinned?: boolean
  options?: Record<string, string | null>
  /** Its place on the free grid (full width, gridPlaces.ts); none until Home is arranged there. */
  grid?: GridPlace | null
}

export interface GridPlace {
  x: number
  y: number
  w: number
  h: number
}

/** A saved grid place, if it is one (numbers in the server's limits). */
function gridPlace(raw: unknown): GridPlace | null {
  const g = raw as Partial<GridPlace> | null | undefined
  if (!g || typeof g !== 'object') return null
  const n = (v: unknown, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : null)
  const x = n(g.x, 0, 11), y = n(g.y, 0, 200), w = n(g.w, 1, 12), h = n(g.h, 1, 12)
  return x === null || y === null || w === null || h === null ? null : { x, y, w: Math.min(w, 12 - x), h }
}

export const MAX_SPAN = 3

export const WIDGETS: Record<BuiltinWidgetId, { name: string; path: string }> = {
  daily_brief: { name: msg('Daily Brief'), path: '/settings/daily-brief' },
  focus: { name: msg('Focus'), path: '/focus' },
  today: { name: msg('Today'), path: '/tasks' },
  daily: { name: msg('Daily note'), path: '/documents' },
  music: { name: msg('Music'), path: '/music' },
  needs: { name: msg('Needs you'), path: '/notifications' },
  week: { name: msg('This week'), path: '/profile' },
  tasks: { name: msg('Tasks'), path: '/tasks' },
  ask: { name: msg('Ask Anemo'), path: '/' },
  documents: { name: msg('Recent documents'), path: '/documents' },
  upcoming: { name: msg('Upcoming'), path: '/calendar' },
  briefing: { name: msg('Briefing'), path: '/automations' },
  board: { name: msg('Task board'), path: '/tasks?view=board' },
  running: { name: msg('Running'), path: '/code' },
  continue: { name: msg('Continue'), path: '/chats' },
}

/** The pages a widget shows something of: it leaves Home once all of them are turned off (Settings > Pages). */
const WIDGET_PAGES: Partial<Record<BuiltinWidgetId, string[]>> = {
  focus: ['focus'],
  week: ['focus'],
  music: ['music'],
  tasks: ['tasks'],
  board: ['tasks'],
  today: ['tasks', 'calendar'],
  upcoming: ['tasks', 'calendar'],
  documents: ['documents'],
  daily: ['documents'],
  briefing: ['automations'],
  running: ['code'],
}

/** Whether a widget has a page left to show, given the pages that are off. */
export function widgetAvailable(id: WidgetId, offPages: readonly string[]): boolean {
  if (isPluginWidget(id)) return true
  const pages = WIDGET_PAGES[id]
  return !pages || pages.some((page) => !offPages.includes(page))
}

export const DEFAULT_LAYOUT: WidgetLayout[] = [
  { id: 'daily_brief', w: 1, h: 2 },
  { id: 'today', w: 1, h: 2 },
  { id: 'daily', w: 1, h: 2 },
  { id: 'focus', w: 1, h: 2 },
  { id: 'music', w: 1, h: 1, hidden: true },
  { id: 'ask', w: 2, h: 1 },
  { id: 'needs', w: 1, h: 1 },
  { id: 'week', w: 1, h: 1, hidden: true },
  { id: 'tasks', w: 1, h: 1, hidden: true },
  { id: 'upcoming', w: 1, h: 1 },
  { id: 'documents', w: 1, h: 1 },
  { id: 'board', w: 3, h: 2, hidden: true },
  { id: 'briefing', w: 1, h: 1, hidden: true },
  { id: 'running', w: 1, h: 1 },
  { id: 'continue', w: 1, h: 1 },
]

export const STARTERS: { name: string; widgets: BuiltinWidgetId[] }[] = [
  { name: msg('Productivity'), widgets: ['needs', 'today', 'daily', 'focus', 'upcoming', 'tasks', 'continue'] },
  { name: msg('Writing'), widgets: ['needs', 'daily', 'documents', 'focus', 'continue', 'ask'] },
  { name: msg('Development'), widgets: ['needs', 'running', 'tasks', 'continue', 'board', 'ask', 'daily'] },
  { name: msg('AI assistance'), widgets: ['needs', 'ask', 'continue', 'daily_brief', 'running', 'documents'] },
]

/** Preserve widget options and plugin records while replacing the arrangement. */
export function starterLayout(layout: WidgetLayout[], widgets: BuiltinWidgetId[]): WidgetLayout[] {
  const priority = new Map<WidgetId, number>(widgets.map((id, index) => [id, index]))
  const rank = (w: WidgetLayout) => priority.get(w.id) ?? widgets.length
  return layout.map((w) => ({ ...w, hidden: !priority.has(w.id), grid: null }))
    .sort((a, b) => rank(a) - rank(b))
}

/** Widgets added in a later version that an existing layout gets next to a related
 *  one rather than at the end (where a widget meant for every day would be missed). */
const ADDED_AFTER: Partial<Record<BuiltinWidgetId, BuiltinWidgetId>> = { daily: 'today', daily_brief: 'needs' }

const clampSpan = (n: unknown, min = 1, max = MAX_SPAN) => Math.min(max, Math.max(min, Math.round(Number(n) || min)))
const known = new Set<string>(WIDGET_IDS)
/** The server keeps ids of at most 120 characters and at most 80 widgets per layout. */
const MAX_ID = 120
const MAX_WIDGETS = 80

/** A widget's own limits: a plugin widget's sizes, 1–3 for the others. */
export function spanLimits(id: WidgetId, plugins: readonly PluginWidget[] = []): { min: Span; max: Span } {
  const plugin = isPluginWidget(id) ? plugins.find((p) => p.id === id) : undefined
  return plugin ? { min: plugin.sizes.min, max: plugin.sizes.max } : { min: [1, 1], max: [MAX_SPAN, MAX_SPAN] }
}

export function normalizeLayout(saved: unknown, plugins: readonly PluginWidget[] = []): WidgetLayout[] {
  const seen = new Set<string>()
  const out: WidgetLayout[] = []
  for (const raw of Array.isArray(saved) ? saved : []) {
    const r = raw as Partial<WidgetLayout> | null
    const id = r?.id
    if (typeof id !== 'string' || seen.has(id)) continue
    if (!known.has(id) && !(isPluginWidget(id) && id.length <= MAX_ID)) continue
    seen.add(id)
    const { min, max } = spanLimits(id as WidgetId, plugins)
    out.push({
      id: id as WidgetId,
      w: clampSpan(r!.w, min[0], max[0]),
      h: clampSpan(r!.h, min[1], max[1]),
      hidden: !!r!.hidden,
      pinned: !!r!.pinned,
      options: r!.options && typeof r!.options === 'object' ? { ...r!.options } : {},
      grid: gridPlace(r!.grid),
    })
  }
  for (const w of DEFAULT_LAYOUT) {
    if (seen.has(w.id)) continue
    const added = { ...w, hidden: !!w.hidden, pinned: false, options: {}, grid: null }
    const after = ADDED_AFTER[w.id as BuiltinWidgetId]
    const at = after ? out.findIndex((x) => x.id === after) : -1
    if (at >= 0) out.splice(at + 1, 0, added)
    else out.push(added)
  }
  for (const p of plugins) {
    if (seen.has(p.id) || out.length >= MAX_WIDGETS) continue
    seen.add(p.id)
    out.push({ id: p.id, w: p.sizes.default[0], h: p.sizes.default[1], hidden: true, pinned: false, options: {}, grid: null })
  }
  return out.slice(0, MAX_WIDGETS)
}

/** What a phone puts first, in this order (spec 28 §3): what needs you, the daily brief,
 *  today, the coding jobs running, the chats to continue, the daily note, what is coming. */
export const PHONE_FIRST: readonly BuiltinWidgetId[] = ['needs', 'daily_brief', 'today', 'running', 'continue', 'daily', 'upcoming']

/** A layout in the phone's default order: PHONE_FIRST, then the others as they were.
 *  Sizes and what is hidden stay as they are. */
export function phoneOrder(layout: WidgetLayout[]): WidgetLayout[] {
  const rank = (w: WidgetLayout) => {
    const at = PHONE_FIRST.indexOf(w.id as BuiltinWidgetId)
    return at < 0 ? PHONE_FIRST.length : at
  }
  return layout.map((w, i) => ({ w, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map(({ w }) => w)
}

/** The layout a screen shows. Phones have their own: until Home is first edited on a
 *  phone it is the wider screens' one (the same widgets shown and hidden) in the phone's
 *  order (phoneOrder). */
export function layoutFor(home: { layout?: unknown[]; mobile_layout?: unknown[] } | undefined, phone: boolean, plugins: readonly PluginWidget[] = []): WidgetLayout[] {
  if (phone && home?.mobile_layout?.length) return normalizeLayout(home.mobile_layout, plugins)
  const layout = normalizeLayout(home?.layout, plugins)
  return phone ? phoneOrder(layout) : layout
}

/** Move a widget to another position in the list. */
export function moveWidget(layout: WidgetLayout[], id: WidgetId, toIndex: number): WidgetLayout[] {
  const from = layout.findIndex((w) => w.id === id)
  if (from < 0 || from === toIndex) return layout
  const next = [...layout]
  const [item] = next.splice(from, 1)
  next.splice(Math.max(0, Math.min(toIndex, next.length)), 0, item)
  return next
}

export function resizeWidget(layout: WidgetLayout[], id: WidgetId, w: number, h: number, plugins: readonly PluginWidget[] = []): WidgetLayout[] {
  const cur = layout.find((x) => x.id === id)
  const { min, max } = spanLimits(id, plugins)
  const nw = clampSpan(w, min[0], max[0])
  const nh = clampSpan(h, min[1], max[1])
  if (!cur || (cur.w === nw && cur.h === nh)) return layout
  return layout.map((x) => (x.id === id ? { ...x, w: nw, h: nh } : x))
}

export function patchWidget(layout: WidgetLayout[], id: WidgetId, patch: Partial<Omit<WidgetLayout, 'id'>>): WidgetLayout[] {
  return layout.map((x) => (x.id === id ? { ...x, ...patch } : x))
}

/** The default layout (a phone's in the phone's order). */
export function resetLayout(plugins: readonly PluginWidget[] = [], phone = false): WidgetLayout[] {
  const layout = normalizeLayout(DEFAULT_LAYOUT, plugins)
  return phone ? phoneOrder(layout) : layout
}

/** The name a widget is shown with (a plugin widget: its title, from the plugin). */
export function widgetName(id: WidgetId, plugins: readonly PluginWidget[] = []): string {
  if (isPluginWidget(id)) return plugins.find((p) => p.id === id)?.name ?? id
  return t(WIDGETS[id].name)
}
