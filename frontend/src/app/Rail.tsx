/**
 * The rail (tablet and desktop; spec 28 §2): a 72px column on the left with the places
 * pinned in Settings > Pages, each an icon with its name under it and its count, then
 * "All" (the launcher). Search and your avatar (Profile, Settings, Sign out) sit at the
 * bottom. A page's tile dragged here from the launcher is pinned.
 *
 * Tapping the place you are on again shows its context panel when it is hidden (a drawer
 * on a tablet upright, back beside the page on a wider screen).
 */
import { type DragEvent, type ReactNode, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Link, useLocation } from 'react-router'
import { LayoutGrid, ListPlus, LogOut, Search, Settings, UserRound } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { toast } from '@/components/ui/toast'
import { useLogout } from '@/features/auth/api'
import { Avatar } from '@/features/profile/Avatar'
import { usePalette } from '@/features/search/paletteStore'
import { useSaveSection } from '@/features/settings/api'
import { movePage, PAGE_INFO, type PageId, useNavigation } from '@/features/settings/navigation'
import { shortcutText } from '@/features/shortcuts/registry'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { openCapture } from '@/features/capture/captureStore'
import { cn } from '@/lib/cn'
import { warmPage } from './warmPages'
import { placeTarget, useLastPlaces } from './lastPlaces'
import { t } from '@/lib/i18n'
import { LauncherContent, PAGE_DRAG_TYPE } from './Launcher'
import { pageEntry } from './pageList'
import { hasPanel, placeAt } from './placePanels'
import { useSidebar } from './sidebarStore'

const ITEM = 'group relative flex w-16 shrink-0 flex-col items-center gap-1 rounded-control py-1.5 text-xs font-medium leading-tight press'
const ICON = 'relative flex h-8 w-11 items-center justify-center rounded-control transition-colors [&>svg]:h-5 [&>svg]:w-5'

function iconClass(active: boolean) {
  return cn(ICON, active ? 'bg-accent-soft text-accent' : 'text-muted group-hover:bg-surface-hover group-hover:text-text')
}

/** One place on the rail. */
function RailLink({ to, label, title, icon, badge, active, onActiveClick }: {
  to: string
  label: string
  title?: string
  icon: ReactNode
  badge?: ReactNode
  active: boolean
  /** Tapping it while you are there: return true when that was handled (the address stays). */
  onActiveClick?: () => boolean
}) {
  return (
    <Link to={to} title={title ?? label} aria-current={active ? 'page' : undefined}
      // Its code is on its way as the pointer reaches it, before the click (app/warmPages.ts).
      onPointerEnter={() => warmPage(to)}
      onPointerDown={() => warmPage(to)}
      onClick={(e) => {
        if (active && onActiveClick?.()) e.preventDefault()
      }}
      className={cn(ITEM, active ? 'text-text' : 'text-muted hover:text-text')}>
      <span className={iconClass(active)}>
        {icon}
        {badge && <span className="absolute -right-1.5 -top-1.5 scale-90 empty:hidden">{badge}</span>}
      </span>
      {/* A long name wraps to a second line rather than being cut. */}
      <span className="line-clamp-2 w-full break-words px-0.5 text-center leading-tight">{label}</span>
    </Link>
  )
}

/** "All": the launcher, as a popover beside the rail. */
function AllButton() {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={t('All pages')} title={t('All pages')} className={cn(ITEM, open ? 'text-text' : 'text-muted hover:text-text')}>
          <span className={iconClass(open)}><LayoutGrid /></span>
          <span className="w-full truncate text-center">{t('All')}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="center" sideOffset={10} collisionPadding={12} aria-label={t('All pages')}
          className="pop z-50 max-h-[var(--radix-popover-content-available-height)] w-[min(44rem,calc(100vw-6rem))] overflow-y-auto rounded-panel border border-border bg-card p-4 shadow-float focus:outline-none">
          <LauncherContent onNavigate={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Your avatar, with a small menu: Profile, Settings, Sign out. */
function AccountMenu() {
  const [open, setOpen] = useState(false)
  const logout = useLogout()
  const item = 'press-row flex h-9 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-base pointer-coarse:h-11 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:text-muted'
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={t('Account')} title={t('Account')}
          className="press flex h-11 w-11 items-center justify-center rounded-full hover:bg-surface-hover">
          <Avatar size={32} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="end" sideOffset={10} collisionPadding={12}
          className="pop z-50 w-52 rounded-card border border-border bg-card p-1.5 shadow-float">
          <div role="menu" aria-label={t('Account')}>
            <Link role="menuitem" to="/settings/profile" onClick={() => setOpen(false)} className={item}><UserRound />{t('Profile')}</Link>
            <Link role="menuitem" to="/settings" onClick={() => setOpen(false)} className={item}><Settings />{t('Settings')}</Link>
            <div aria-hidden className="mx-1 my-1 h-px bg-border" />
            <button type="button" role="menuitem" onClick={() => logout.mutate()} className={item}><LogOut />{t('Sign out')}</button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function Rail({ className }: { className?: string }) {
  const { pathname } = useLocation()
  const here = placeAt(pathname)
  // Each item opens its section where you were (lastPlaces.ts).
  const places = useLastPlaces((s) => s.places)
  const navigation = useNavigation()
  const save = useSaveSection('navigation')
  const openSearch = usePalette((s) => s.setOpen)
  const { wide } = useDeviceClass()
  const [dropping, setDropping] = useState(false)

  /** The place's panel, when it is hidden: back beside the page, or over it as a drawer. */
  const showPanel = () => {
    // A place whose list is its panel: a hidden panel comes back (that is its list); a
    // panel in sight lets the link lead to the section's list page (spec 30).
    if (!hasPanel(here)) return false
    const { collapsed, setCollapsed, setDrawer } = useSidebar.getState()
    if (wide) {
      if (!collapsed) return false
      setCollapsed(false)
    } else {
      setDrawer(true)
    }
    return true
  }

  const dragged = (e: DragEvent) => e.dataTransfer.types.includes(PAGE_DRAG_TYPE)
  const onDragOver = (e: DragEvent) => {
    if (!dragged(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDropping(true)
  }
  const onDrop = (e: DragEvent) => {
    setDropping(false)
    if (!dragged(e)) return
    e.preventDefault()
    const id = e.dataTransfer.getData(PAGE_DRAG_TYPE)
    if (!(id in PAGE_INFO) || navigation.pinned.includes(id as PageId)) return
    save.mutate(movePage(navigation, id as PageId, 'pinned'), {
      onSuccess: () => toast({ message: t('{page} is on the rail', { page: t(PAGE_INFO[id as PageId].label) }) }),
      onError: (err) => toast({ message: errorMessage(err) }),
    })
  }

  return (
    <nav aria-label={t('Places')} data-plugin-anchor="sidebar" data-dropping={dropping || undefined}
      onDragOver={onDragOver} onDragLeave={() => setDropping(false)} onDrop={onDrop}
      className={cn('glass flex h-full w-18 shrink-0 flex-col items-center border-r border-border bg-surface pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))] transition-colors',
        dropping && 'bg-accent-soft', className)}>
      <div className="no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto">
        {navigation.pinned.map((id) => {
          const page = pageEntry(id)
          return (
            <RailLink key={id} to={placeTarget(page.to, pathname, places)} label={page.short ?? page.label} title={page.title ?? page.label} icon={page.icon} badge={page.badge}
              active={here === id} onActiveClick={showPanel} />
          )
        })}
        <div aria-hidden className="my-1.5 h-px w-8 shrink-0 bg-border" />
        <AllButton />
      </div>
      <div className="flex shrink-0 flex-col items-center gap-2 pt-2">
        {/* Capture (spec 34): for tablets, which have no N key and no ＋ tab. */}
        <button type="button" aria-label={t('Capture')} title={t('Capture ({keys})', { keys: shortcutText('app.capture') })} onClick={() => openCapture()}
          className={cn(ITEM, 'text-muted hover:text-text')}>
          <span className={iconClass(false)}><ListPlus /></span>
          <span className="w-full truncate text-center">{t('Capture')}</span>
        </button>
        <button type="button" aria-label={t('Search')} title={t('Search ({keys})', { keys: shortcutText('app.search') })} onClick={() => openSearch(true)}
          className={cn(ITEM, 'text-muted hover:text-text')}>
          <span className={iconClass(false)}><Search /></span>
          <span className="w-full truncate text-center">{t('Search')}</span>
        </button>
        <AccountMenu />
      </div>
    </nav>
  )
}
