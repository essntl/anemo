/**
 * The launcher (spec 28 §2): every place of the app one step away. The rail's "All"
 * opens it as a popover (Rail.tsx); a phone's More shows the same content in a sheet,
 * where it is narrow (`narrow`, spec 28 §3): Recent as two columns of cards, then every page
 * that is not one of the phone's tabs, three or four a row, under the same small group headings as
 * the launcher ("All pages", with "Edit tabs" leading to Settings > Pages). Nothing in it
 * scrolls sideways, and long tile names can wrap.
 *
 * From the top: a search field (typing hands over to the Ctrl+K search with the text),
 * Recent (the last four things opened, recentStore), then the pages as tiles in groups:
 * Work, Agents, You, Plugins and the saved views. A pinned page (on the rail) has a pin
 * mark; a tile shows its G-letter (G then that letter opens it from anywhere); on a
 * desktop a page's tile can be dragged onto the rail to pin it.
 */
import type { DragEvent, ReactNode } from 'react'
import { warmOnIntent } from './warmPages'
import { Link, useLocation } from 'react-router'
import { CheckSquare, FileText, MessageSquare, MonitorSmartphone, Pin, Rows3, Search, Settings, SquareTerminal, UserRound } from 'lucide-react'
import { NamedIcon, PluginIcon } from '@/features/plugins/PluginIcon'
import { pluginPageLink, usePluginUis } from '@/features/plugins/slotData'
import { usePalette } from '@/features/search/paletteStore'
import { isOffAddress, pageAt, PAGE_IDS, type PageId, useNavigation } from '@/features/settings/navigation'
import { type KeyCombo, type ShortcutId, SHORTCUTS } from '@/features/shortcuts/registry'
import { Kbd, ShortcutKeys } from '@/features/shortcuts/ShortcutKeys'
import { useViews } from '@/features/views/api'
import { viewsOf } from '@/features/views/query'
import { cn } from '@/lib/cn'
import { usePlaceTarget } from './lastPlaces'
import { msg, rich, t } from '@/lib/i18n'
import { pageEntry } from './pageList'
import { useScope } from './projectStore'
import { type RecentItem, type RecentKind, useRecent } from './recentStore'

/** The type of a page dragged from the launcher onto the rail (its id). */
export const PAGE_DRAG_TYPE = 'application/x-anemo-page'

/** How many recent items show. */
export const RECENT_SHOWN = 4

/** The groups of the launcher's tiles, in order (spec 28 implementation notes). */
export const LAUNCHER_GROUPS: { id: 'work' | 'agents' | 'you'; title: string; pages: PageId[] }[] = [
  { id: 'work', title: msg('Work'), pages: ['tasks', 'calendar', 'documents', 'files', 'projects'] },
  { id: 'agents', title: msg('Agents'), pages: ['code', 'automations', 'runs', 'agents', 'memory', 'activity'] },
  { id: 'you', title: msg('You'), pages: ['focus', 'music'] },
]

const RECENT_KINDS: Record<RecentKind, { label: string; icon: ReactNode }> = {
  chat: { label: msg('Chat'), icon: <MessageSquare /> },
  document: { label: msg('Document'), icon: <FileText /> },
  code: { label: msg('Code job'), icon: <SquareTerminal /> },
  task: { label: msg('Task'), icon: <CheckSquare /> },
}

interface Tile {
  key: string
  to: string
  label: string
  /** A shorter name for a narrow grid ("Docs"). */
  short?: string
  title?: string
  icon: ReactNode
  badge?: ReactNode
  /** A page of Settings > Pages: it can be pinned (dragged onto the rail). */
  page?: PageId
  pinned?: boolean
  /** The G shortcut that opens it. */
  goto?: ShortcutId
}

const gotoOf = (id: string): ShortcutId | undefined => (`goto.${id}` in SHORTCUTS ? (`goto.${id}` as ShortcutId) : undefined)

function pageTile(id: PageId, pinned: boolean): Tile {
  const entry = pageEntry(id)
  return { key: id, to: entry.to, label: entry.label, short: entry.short, title: entry.title, icon: entry.icon, badge: entry.badge, page: id, pinned, goto: gotoOf(id) }
}

/** The tiles of each group: the pages that are not turned off. `narrow`: a phone, which has no rail. */
function useTileGroups(narrow: boolean): { id: string; title: string; tiles: Tile[] }[] {
  const navigation = useNavigation()
  const scope = useScope()
  const views = viewsOf(useViews().data ?? [], scope.kind === 'project' ? scope.project.id : null)
  const plugins = usePluginUis().filter((u) => u.slot === 'page')
  const on = (id: PageId) => !navigation.off.includes(id)
  const tile = (id: PageId) => pageTile(id, navigation.pinned.includes(id))
  const grouped = new Set(LAUNCHER_GROUPS.flatMap((g) => g.pages))
  // A page of no group (Home, the Inbox, Chats) that is not on the rail still needs a way in: it leads Work.
  // A phone has no rail: there each of them has a tile (those that are tabs are left out later).
  const loose = (narrow ? PAGE_IDS : navigation.more).filter((id) => !grouped.has(id))
  const groups = LAUNCHER_GROUPS.map((g) => {
    const tiles = [...(g.id === 'work' ? loose : []), ...g.pages].filter(on).map(tile)
    if (g.id === 'you') {
      tiles.push({ key: 'profile', to: '/profile', label: t('Profile'), icon: <UserRound /> })
      tiles.push(
        { key: 'devices', to: '/settings/devices', label: t('Devices'), icon: <MonitorSmartphone /> },
        { key: 'settings', to: '/settings', label: t('Settings'), icon: <Settings />, goto: 'goto.settings' },
      )
    }
    return { id: g.id, title: t(g.title), tiles }
  })
  const pluginTiles: Tile[] = plugins.map((ui) => ({
    key: `plugin:${ui.plugin}/${ui.id}`,
    to: pluginPageLink(ui.plugin, ui.id),
    label: ui.title ?? ui.plugin_name,
    icon: <NamedIcon name={ui.icon} fallback={<PluginIcon url={ui.icon_url} size={20} className="rounded-control" />} />,
  }))
  const viewTiles: Tile[] = views.map((v) => ({ key: `view:${v.id}`, to: `/views/${v.id}`, label: v.name, icon: <Rows3 /> }))
  return [
    ...groups,
    { id: 'plugins', title: t('Plugins'), tiles: pluginTiles },
    { id: 'views', title: t('Views'), tiles: viewTiles },
  ].filter((g) => g.tiles.length > 0)
}

function TileLink({ tile, narrow, onNavigate }: { tile: Tile; narrow: boolean; onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const current = tile.page ? pageAt(pathname) === tile.page : pathname === tile.to
  const draggable = !narrow
  const letters: KeyCombo | undefined = tile.goto && SHORTCUTS[tile.goto].keys[0]
  const onDragStart = (e: DragEvent) => {
    if (!tile.page) return
    e.dataTransfer.setData(PAGE_DRAG_TYPE, tile.page)
    e.dataTransfer.setData('text/plain', tile.label)
    e.dataTransfer.effectAllowed = 'copy'
  }
  // A page's tile (and Settings') opens it where you were (lastPlaces.ts).
  const to = usePlaceTarget(tile.to)
  return (
    <Link to={to} {...warmOnIntent(to)} title={tile.title ?? tile.label} onClick={onNavigate} draggable={draggable && Boolean(tile.page)} onDragStart={onDragStart}
      aria-current={current ? 'page' : undefined} data-page={tile.page} data-pinned={tile.pinned || undefined}
      className={cn('group relative flex min-w-0 items-center rounded-control press-row focus-visible:bg-surface-hover',
        narrow ? 'flex-col gap-1 px-0.5 py-1.5 text-center' : 'min-h-11 gap-2 px-2 py-1.5',
        current && 'bg-accent-soft text-accent')}>
      <span data-place={tile.page} className={cn('launcher-symbol relative flex shrink-0 items-center justify-center',
        narrow ? 'h-10 w-10 rounded-xl border border-border/50 bg-card [&>svg]:h-4.5 [&>svg]:w-4.5' : 'h-8 w-8 rounded-control bg-surface-2 text-accent [&>svg]:h-4.5 [&>svg]:w-4.5')}>
        {tile.icon}
        {tile.badge && <span className="absolute -right-2 -top-2 scale-90 empty:hidden">{tile.badge}</span>}
      </span>
      <span className={cn('min-w-0 font-medium leading-tight', narrow ? 'line-clamp-2 w-full break-words text-xs' : 'flex-1 break-words text-sm')}>
        {narrow ? (tile.short ?? tile.label) : (tile.title ?? tile.label)}
      </span>
      {/* The rail's pin means nothing on a phone, which has no rail. */}
      {tile.pinned && !narrow && <Pin aria-label={t('On the rail')} className="h-3 w-3 shrink-0 text-accent" />}
      {letters && letters.then && (
        <span aria-hidden className="shrink-0 text-xs uppercase tracking-widest text-subtle max-md:hidden pointer-coarse:hidden">
          {`${letters.key} ${letters.then}`}
        </span>
      )}
    </Link>
  )
}

function RecentCard({ item, onNavigate }: { item: RecentItem; onNavigate?: () => void }) {
  const kind = RECENT_KINDS[item.kind]
  return (
    <Link to={item.to} {...warmOnIntent(item.to)} onClick={onNavigate} title={item.title}
      className="flex min-w-0 flex-col gap-0.5 rounded-xl border border-border/50 bg-surface-2/60 px-3 py-2 hover:border-border-strong press-row">
      <span className="flex items-center gap-1.5 text-xs text-subtle [&>svg]:h-3.5 [&>svg]:w-3.5">{kind.icon}{t(kind.label)}</span>
      <span className="truncate text-sm font-medium">{item.title}</span>
    </Link>
  )
}

function Heading({ children, className }: { children: ReactNode; className?: string }) {
  return <h3 className={cn('px-1 pb-1 text-xs font-semibold uppercase tracking-wider text-subtle', className)}>{children}</h3>
}

/**
 * What the launcher shows. `onNavigate` closes what holds it (after a tile, a recent
 * item, or when the search takes over). `narrow`: a phone's sheet.
 */
export function LauncherContent({ onNavigate, narrow = false }: { onNavigate?: () => void; narrow?: boolean }) {
  const { phone_tabs: tabs, off } = useNavigation()
  const recent = useRecent((s) => s.items).filter((item) => !isOffAddress(item.to, off)).slice(0, RECENT_SHOWN)
  const groups = useTileGroups(narrow)
  const openSearch = usePalette((s) => s.openWith)
  // A phone: every page that is not one of its tabs, in its group (a group of tabs only goes).
  const phoneGroups = narrow
    ? groups.map((g) => ({ ...g, tiles: g.tiles.filter((tile) => !tile.page || !tabs.includes(tile.page)) })).filter((g) => g.tiles.length > 0)
    : []
  return (
    <div className={cn('flex flex-col', narrow ? 'gap-3' : 'gap-4')} data-testid="launcher">
      {/* The search: the first letter typed moves over to the Ctrl+K search, which goes on from there. */}
      <label className={cn('flex shrink-0 items-center gap-2.5 border border-border/70 bg-surface-2/80 px-3.5 focus-within:border-accent',
        narrow ? 'h-10 rounded-full' : 'h-11 rounded-card')}>
        <Search className="h-4 w-4 shrink-0 text-subtle" />
        <input value="" aria-label={t('Search')} placeholder={narrow ? t('Search everything') : t('Jump to a page, chat, document…')}
          onChange={(e) => {
            if (!e.target.value) return
            onNavigate?.()
            openSearch(e.target.value)
          }}
          className="min-w-0 flex-1 bg-transparent text-base placeholder:text-subtle focus:outline-none" />
        {!narrow && <ShortcutKeys id="app.search" className="max-md:hidden" />}
      </label>

      {recent.length > 0 && (
        <section aria-label={t('Recent')}>
          <Heading>{t('Recent')}</Heading>
          <div className={cn('grid gap-2', narrow ? 'grid-cols-2' : 'grid-cols-4')}>
            {recent.map((item) => <RecentCard key={`${item.kind}:${item.id}`} item={item} onNavigate={onNavigate} />)}
          </div>
        </section>
      )}

      {narrow ? (
        <section aria-label={t('All pages')}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <Heading className="pb-0">{t('All pages')}</Heading>
            {/* The phone's tabs are chosen in Settings > Pages. */}
            <Link to="/settings/pages#phone-tabs" onClick={onNavigate}
              className="-my-2 flex h-11 items-center px-1 text-xs font-medium text-accent">
              {t('Edit tabs')}
            </Link>
          </div>
          {/* Grouped surfaces: calm visual structure instead of an undifferentiated wall of icons. */}
          <div className="flex flex-col gap-2.5 pt-0.5">
            {phoneGroups.map((group) => (
              <section key={group.id} aria-label={group.title} className="rounded-2xl border border-border/40 bg-surface-2/45 px-2 pb-2 pt-2">
                <h4 className="px-1.5 pb-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">{group.title}</h4>
                <div className="grid grid-cols-4 max-[400px]:grid-cols-3 gap-x-1 gap-y-1.5">
                  {group.tiles.map((tile) => <TileLink key={tile.key} tile={tile} narrow onNavigate={onNavigate} />)}
                </div>
              </section>
            ))}
          </div>
        </section>
      ) : groups.map((group) => (
        <section key={group.id} aria-label={group.title}>
          <Heading>{group.title}</Heading>
          <div className="grid grid-cols-3 gap-1">
            {group.tiles.map((tile) => <TileLink key={tile.key} tile={tile} narrow={false} onNavigate={onNavigate} />)}
          </div>
        </section>
      ))}

      {!narrow && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm text-muted">
          <Link to="/settings/pages" onClick={onNavigate} className="font-medium text-accent hover:underline">{t('Customize pages')}</Link>
          <span>{t('Drag a tile onto the rail to pin it')}</span>
          <span className="flex items-center gap-1.5">{rich('<k>G</k> then a letter jumps anywhere', { k: (c) => <Kbd>{c}</Kbd> })}</span>
        </div>
      )}
    </div>
  )
}
