/**
 * Where each page of the app goes: on the rail ("pinned"), in the launcher ("more", the
 * rail's "All" and a phone's More), or off. Chosen in Settings > Pages and stored on the
 * server (settings section `navigation`), so every device shows the same. A page that is
 * off is in no menu and not in search, its address leads Home, and the agents don't get
 * its tools. A phone has its own four bottom tabs (`phone_tabs`), More always among them.
 * docs/specs/28-cross-platform-navigation.md.
 */
import {
  Bot, Brain, CalendarDays, CheckSquare, Clock, FileText, FolderKanban, FolderOpen, History, House, Inbox, type LucideIcon, MessagesSquare, Music, SquareTerminal, Timer, Undo2,
} from 'lucide-react'
import type { Schemas } from '@/api/client'
import { msg } from '@/lib/i18n'
import { useSettings } from './api'

export type PageId = NonNullable<Schemas['NavigationSettings']['pinned']>[number]
/** A phone's bottom tab: a page, or More (the launcher as a sheet). */
export type PhoneTab = PageId | 'more'
/** The three lists (every page is in exactly one), and the phone's tabs. */
export interface Navigation {
  pinned: PageId[]
  more: PageId[]
  off: PageId[]
  phone_tabs: PhoneTab[]
}
export type Place = 'pinned' | 'more' | 'off'
export const PLACES: Place[] = ['pinned', 'more', 'off']

export interface PageInfo {
  /** Its address; pages inside it (/runs/…) belong to it too. */
  to: string
  icon: LucideIcon
  label: string
  /** The full name, when `label` is a short one. */
  title?: string
  /** A shorter name where room is tight (the rail, a phone tab), e.g. "Docs". */
  short?: string
  /** Other addresses that are part of it. */
  alsoAt?: string[]
  /** Turning it off also takes its tools from the agents. */
  hasTools?: boolean
}

export const PAGE_INFO: Record<PageId, PageInfo> = {
  home: { to: '/home', icon: House, label: msg('Home') },
  notifications: { to: '/notifications', icon: Inbox, label: msg('Inbox') },
  // A conversation (/c/…) and a new chat (/) are part of Chats.
  chats: { to: '/chats', icon: MessagesSquare, label: msg('Chats'), alsoAt: ['/c'] },
  tasks: { to: '/tasks', icon: CheckSquare, label: msg('Tasks'), hasTools: true },
  calendar: { to: '/calendar', icon: CalendarDays, label: msg('Calendar'), hasTools: true },
  documents: { to: '/documents', icon: FileText, label: msg('Documents'), short: msg('Docs') },
  files: { to: '/files', icon: FolderOpen, label: msg('Files') },
  projects: { to: '/projects', icon: FolderKanban, label: msg('Projects') },
  focus: { to: '/focus', icon: Timer, label: msg('Focus'), alsoAt: ['/stats'], hasTools: true },
  music: { to: '/music', icon: Music, label: msg('Music'), hasTools: true },
  runs: { to: '/runs', icon: History, label: msg('Runs') },
  code: { to: '/code', icon: SquareTerminal, label: msg('Code'), hasTools: true },
  automations: { to: '/automations', icon: Clock, label: msg('Automations'), hasTools: true },
  agents: { to: '/agents', icon: Bot, label: msg('Agents'), title: msg('Profiles & Skills') },
  memory: { to: '/memory', icon: Brain, label: msg('Memory') },
  activity: { to: '/activity', icon: Undo2, label: msg('Activity') },
}
export const PAGE_IDS = Object.keys(PAGE_INFO) as PageId[]

/** Home is where the app opens, the Inbox is where approvals wait, Chats is where the
 *  conversations are: these cannot be turned off. */
export const ALWAYS_ON: readonly PageId[] = ['home', 'notifications', 'chats']

/** How many bottom tabs a phone has (with the new-chat button in the middle). */
export const PHONE_TAB_COUNT = 4
export const DEFAULT_PHONE_TABS: PhoneTab[] = ['home', 'chats', 'tasks', 'more']

export const DEFAULT_NAVIGATION: Navigation = {
  pinned: ['home', 'notifications', 'chats', 'tasks', 'calendar', 'documents', 'code'],
  more: ['files', 'projects', 'focus', 'music', 'runs', 'automations', 'agents', 'memory', 'activity'],
  off: [],
  phone_tabs: DEFAULT_PHONE_TABS,
}

/**
 * The phone's tabs made usable: known pages that are not off, each once, and More among
 * them (in place of the last one if it was missing); short lists are filled from the
 * defaults, then the rail's pages.
 */
export function normalizePhoneTabs(saved: readonly string[] | undefined, off: readonly PageId[], pinned: readonly PageId[] = DEFAULT_NAVIGATION.pinned): PhoneTab[] {
  const ok = (id: string): id is PhoneTab => id === 'more' || (id in PAGE_INFO && !off.includes(id as PageId))
  const tabs: PhoneTab[] = []
  for (const id of saved ?? DEFAULT_PHONE_TABS) if (ok(id) && !tabs.includes(id)) tabs.push(id)
  for (const id of [...DEFAULT_PHONE_TABS, ...pinned]) {
    if (tabs.length >= PHONE_TAB_COUNT) break
    if (ok(id) && !tabs.includes(id)) tabs.push(id)
  }
  const four = tabs.slice(0, PHONE_TAB_COUNT)
  if (!four.includes('more')) four[four.length - 1] = 'more'
  return four
}

/**
 * The phone's tabs with `slot` set to `tab`. A tab that is already in another slot swaps
 * places with the one there, so no tab is there twice; More only moves (a slot holding it
 * takes another tab only by swapping with that tab's slot), so it is never lost.
 */
export function setPhoneTab(tabs: readonly PhoneTab[], slot: number, tab: PhoneTab): PhoneTab[] {
  const next = [...tabs]
  const from = next.indexOf(tab)
  if (slot < 0 || slot >= next.length || from === slot) return next
  if (from >= 0) next[from] = next[slot]
  else if (next[slot] === 'more') return next
  next[slot] = tab
  return next
}

/** The choices for one of the phone's tab slots: the pages that are not off and More; for the slot
 *  that holds More, only the other tabs (choosing one swaps them, see setPhoneTab). */
export function phoneTabChoices(navigation: Navigation, slot: number): PhoneTab[] {
  if (navigation.phone_tabs[slot] === 'more') return [...navigation.phone_tabs]
  return [...PAGE_IDS.filter((id) => !navigation.off.includes(id)), 'more']
}

/**
 * A saved choice made usable: unknown pages and repeats are dropped, a page that is in
 * no list (one added in a later version) goes under "More", and Home and the Inbox are
 * never off.
 */
export function normalizeNavigation(saved: Partial<Navigation> | undefined): Navigation {
  if (!saved) return DEFAULT_NAVIGATION
  const seen = new Set<PageId>()
  const take = (ids: readonly string[] | undefined, allow: (id: PageId) => boolean = () => true) =>
    (ids ?? []).filter((id): id is PageId => {
      if (!(id in PAGE_INFO) || seen.has(id as PageId) || !allow(id as PageId)) return false
      seen.add(id as PageId)
      return true
    })
  const off = take(saved.off, (id) => !ALWAYS_ON.includes(id))
  const pinned = take(saved.pinned)
  const more = take(saved.more)
  // Chats became a page of its own (spec 28): a choice saved before has it on the rail, after the Inbox.
  if (!seen.has('chats')) {
    seen.add('chats')
    const at = pinned.indexOf('notifications')
    pinned.splice(at < 0 ? Math.min(1, pinned.length) : at + 1, 0, 'chats')
  }
  return { pinned, more: [...more, ...PAGE_IDS.filter((id) => !seen.has(id))], off, phone_tabs: normalizePhoneTabs(saved.phone_tabs, off, pinned) }
}

export const placeOf = (navigation: Navigation, id: PageId): Place =>
  navigation.pinned.includes(id) ? 'pinned' : navigation.off.includes(id) ? 'off' : 'more'

/** The page moved to the end of another list. */
export function movePage(navigation: Navigation, id: PageId, place: Place): Navigation {
  if (place === 'off' && ALWAYS_ON.includes(id)) return navigation
  const without = (ids: PageId[]) => ids.filter((other) => other !== id)
  const next = { ...navigation, pinned: without(navigation.pinned), more: without(navigation.more), off: without(navigation.off) }
  next[place] = [...next[place], id]
  // A page turned off leaves the phone's tabs too.
  return place === 'off' ? { ...next, phone_tabs: normalizePhoneTabs(next.phone_tabs.filter((tab) => tab !== id), next.off, next.pinned) } : next
}

/** The page one step up (-1) or down (1) in its list. */
export function shiftPage(navigation: Navigation, id: PageId, by: -1 | 1): Navigation {
  const place = placeOf(navigation, id)
  const ids = [...navigation[place]]
  const from = ids.indexOf(id)
  const to = from + by
  if (from < 0 || to < 0 || to >= ids.length) return navigation
  ;[ids[from], ids[to]] = [ids[to], ids[from]]
  return { ...navigation, [place]: ids }
}

const within = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`)

/** The page an address belongs to, if it is one of these. */
export function pageAt(pathname: string): PageId | undefined {
  return PAGE_IDS.find((id) => [PAGE_INFO[id].to, ...(PAGE_INFO[id].alsoAt ?? [])].some((to) => within(pathname, to)))
}

/** Whether the address is of a page that is turned off. */
export function isOffAddress(pathname: string, off: readonly PageId[]): boolean {
  const id = pageAt(pathname.split(/[?#]/)[0])
  return id !== undefined && off.includes(id)
}

/** The saved choice (the default one until the settings have loaded). */
export function useNavigation(): Navigation {
  return normalizeNavigation(useSettings().data?.navigation)
}

/** The pages that are turned off. */
export function useOffPages(): PageId[] {
  return useNavigation().off
}
