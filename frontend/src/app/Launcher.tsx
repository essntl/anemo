/**
 * The launcher (spec 28 §2): every place of the app one step away. The rail's "All"
 * opens it as a popover (Rail.tsx); a phone's More shows the same content in a sheet,
 * where it is narrow (`narrow`, spec 28 §3): Recent as two columns of cards, then every page
 * that is not one of the phone's tabs, four a row, under the same small group headings as
 * the launcher ("All pages", with "Edit tabs" leading to Settings > Pages). Nothing in it
 * scrolls sideways, and a tile's name stays on one line.
 *
 * From the top: a search field (typing hands over to the Ctrl+K search with the text),
 * Recent (the last four things opened, recentStore), then the pages as tiles in groups:
 * Work, Agents, You, Plugins and the saved views. A pinned page (on the rail) has a pin
 * mark; a tile shows its G-letter (G then that letter opens it from anywhere); on a
 * desktop a page's tile can be dragged onto the rail to pin it.
 */
import type { DragEvent, ReactNode } from 'react'
import { Link } from 'react-router'
import { ChartColumn, CheckSquare, FileText, MessageSquare, MonitorSmartphone, Pin, Rows3, Search, Settings, SquareTerminal } from 'lucide-react'
import { NamedIcon, PluginIcon } from '@/features/plugins/PluginIcon'
import { pluginPageLink, usePluginUis } from '@/features/plugins/slotData'
import { usePalette } from '@/features/search/paletteStore'
import { isOffAddress, PAGE_IDS, type PageId, useNavigation } from '@/features/settings/navigation'
import { type KeyCombo, type ShortcutId, SHORTCUTS } from '@/features/shortcuts/registry'
import { Kbd, ShortcutKeys } from '@/features/shortcuts/ShortcutKeys'
import { useViews } from '@/features/views/api'
import { viewsOf } from '@/features/views/query'
import { cn } from '@/lib/cn'
import { usePlaceHref } from './lastPlaces'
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
      if (!isOffAddress('/stats', navigation.off)) tiles.push({ key: 'stats', to: '/stats', label: t('Stats'), icon: <ChartColumn /> })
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
  const draggable = !narrow
  const letters: KeyCombo | undefined = tile.goto && SHORTCUTS[tile.goto].keys[0]
  const onDragStart = (e: DragEvent) => {
    if (!tile.page) return
    e.dataTransfer.setData(PAGE_DRAG_TYPE, tile.page)
    e.dataTransfer.setData('text/plain', tile.label)
    e.dataTransfer.effectAllowed = 'copy'
  }
  // A page's tile (and Settings') opens it where you were (lastPlaces.ts).
  const section = tile.page ?? (tile.to === '/settings' ? 'settings' : undefined)
  const to = usePlaceHref(section ?? '', tile.to)
  return (
    <Link to={section ? to : tile.to} title={tile.title ?? tile.label} onClick={onNavigate} draggable={draggable && Boolean(tile.page)} onDragStart={onDragStart}
      data-page={tile.page} data-pinned={tile.pinned || undefined}
      className={cn('group relative flex min-w-0 flex-col items-center gap-1.5 rounded-card px-1 text-center hover:bg-surface-hover focus-visible:bg-surface-hover',
        narrow ? 'pb-1.5 pt-2' : 'pb-2 pt-3')}>
      <span className={cn('relative flex items-center justify-center rounded-card border border-border bg-surface-2 text-text',
        narrow ? 'h-12 w-12 [&>svg]:h-5.5 [&>svg]:w-5.5' : 'h-11 w-11 [&>svg]:h-5 [&>svg]:w-5')}>
        {tile.icon}
        {tile.badge && <span className="absolute -right-2 -top-2 scale-90 empty:hidden">{tile.badge}</span>}
      </span>
      {/* One line, never broken inside a word ("Automation / s"): too long, it ends in "…". */}
      <span className={cn('w-full truncate font-medium leading-tight', narrow ? 'text-xs' : 'text-sm')}>{narrow ? (tile.short ?? tile.label) : tile.label}</span>
      {/* The rail's pin means nothing on a phone, which has no rail. */}
      {tile.pinned && !narrow && <Pin aria-label={t('On the rail')} className="absolute left-2 top-1.5 h-3 w-3 text-accent" />}
      {letters && letters.then && (
        <span aria-hidden className="absolute right-2 top-1 text-xs uppercase tracking-widest text-subtle max-md:hidden pointer-coarse:hidden">
          {`${letters.key} ${letters.then}`}
        </span>
      )}
    </Link>
  )
}

function RecentCard({ item, onNavigate }: { item: RecentItem; onNavigate?: () => void }) {
  const kind = RECENT_KINDS[item.kind]
  return (
    <Link to={item.to} onClick={onNavigate} title={item.title}
      className="flex min-w-0 flex-col gap-1 rounded-card border border-border bg-surface-2 px-3 py-2.5 hover:border-border-strong hover:bg-surface-hover">
      <span className="flex items-center gap-1.5 text-xs text-muted [&>svg]:h-3.5 [&>svg]:w-3.5">{kind.icon}{t(kind.label)}</span>
      <span className="truncate text-base font-medium">{item.title}</span>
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
  const recent = useRecent((s) => s.items).slice(0, RECENT_SHOWN)
  const groups = useTileGroups(narrow)
  const tabs = useNavigation().phone_tabs
  const openSearch = usePalette((s) => s.openWith)
  // A phone: every page that is not one of its tabs, in its group (a group of tabs only goes).
  const phoneGroups = narrow
    ? groups.map((g) => ({ ...g, tiles: g.tiles.filter((tile) => !tile.page || !tabs.includes(tile.page)) })).filter((g) => g.tiles.length > 0)
    : []
  return (
    <div className="flex flex-col gap-4" data-testid="launcher">
      {/* The search: the first letter typed moves over to the Ctrl+K search, which goes on from there. */}
      <label className="flex h-11 shrink-0 items-center gap-2.5 rounded-card border border-border bg-surface-2 px-3 focus-within:border-accent">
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
          <div className="flex items-center justify-between gap-2">
            <Heading>{t('All pages')}</Heading>
            {/* The phone's tabs are chosen in Settings > Pages. */}
            <Link to="/settings/pages#phone-tabs" onClick={onNavigate}
              className="-my-2 flex h-11 items-center px-1 pb-1 text-sm font-medium text-accent">
              {t('Edit tabs')}
            </Link>
          </div>
          {/* Room between the tiles and the groups: a wall of icons was hard to read (spec 30). */}
          <div className="flex flex-col gap-5 pt-1">
            {phoneGroups.map((group) => (
              <section key={group.id} aria-label={group.title}>
                <h4 className="px-1 pb-1.5 text-xs font-medium text-muted">{group.title}</h4>
                <div className="grid grid-cols-4 gap-x-2 gap-y-3">
                  {group.tiles.map((tile) => <TileLink key={tile.key} tile={tile} narrow onNavigate={onNavigate} />)}
                </div>
              </section>
            ))}
          </div>
        </section>
      ) : groups.map((group) => (
        <section key={group.id} aria-label={group.title}>
          <Heading>{group.title}</Heading>
          <div className="grid grid-cols-6 gap-1">
            {group.tiles.map((tile) => <TileLink key={tile.key} tile={tile} narrow={false} onNavigate={onNavigate} />)}
          </div>
        </section>
      ))}

      {!narrow && (
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3 text-sm text-muted">
          <span>{t('Drag a tile onto the rail to pin it')}</span>
          <span className="flex items-center gap-1.5">{rich('<k>G</k> then a letter jumps anywhere', { k: (c) => <Kbd>{c}</Kbd> })}</span>
        </div>
      )}
    </div>
  )
}
