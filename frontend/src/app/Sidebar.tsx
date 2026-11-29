import type { ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router'
import { ChevronRight, Inbox, MessagesSquare, Plus, Search, Settings, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Logo } from '@/components/ui/Logo'
import { ConversationList } from '@/features/chat/components/ConversationList'
import { usePalette } from '@/features/search/paletteStore'
import { shortcutText } from '@/features/shortcuts/registry'
import { ViewLinks } from '@/features/views/ViewLinks'
import { PluginLinks } from '@/features/plugins/slots'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { InboxBadge } from './badges'
import { usePages } from './pageList'
import { PagesFolder } from './PagesFolder'
import { ScopeControl } from './ScopeControl'

const ROW = 'flex h-(--nav-row-h) min-w-0 items-center gap-2.5 rounded-control px-2.5 text-sm font-medium transition-colors pointer-coarse:h-10'
const ROW_ON = 'bg-surface-2 font-semibold text-text [&>span>svg]:text-accent'
const ROW_OFF = 'text-text hover:bg-surface-hover [&>span>svg]:text-muted'

/** A round icon button in the phone menu's header. */
function HeaderLink({ to, label, icon, badge, onClick }: { to: string; label: string; icon: ReactNode; badge?: ReactNode; onClick?: () => void }) {
  return (
    <NavLink to={to} aria-label={label} title={label} onClick={onClick}
      className={({ isActive }) =>
        cn('relative flex h-10 w-10 items-center justify-center rounded-control [&>svg]:h-5 [&>svg]:w-5',
          isActive ? 'bg-surface-2 text-accent' : 'text-muted hover:bg-surface-hover hover:text-text')}>
      {icon}
      {badge && <span className="absolute -right-0.5 -top-0.5 scale-75">{badge}</span>}
    </NavLink>
  )
}

/** A thin line that sets the parts of the menu apart. */
function Divider({ className }: { className?: string }) {
  return <div aria-hidden className={cn('h-px shrink-0 bg-border', className)} />
}

/**
 * The phone menu (the drawer from the left, AppLayout): search, the Inbox and Settings
 * in its header, the Chats project choice, a new chat, the chats, and every page folded
 * into one bar (PagesFolder). Tablets and desktops have the rail and the Chats panel
 * instead (spec 28); the phone's own navigation is reworked next (part C).
 */
export function Sidebar({ className, onClose }: { className?: string; onClose: () => void }) {
  const navigate = useNavigate()
  const openSearch = usePalette((s) => s.setOpen)
  const searchTitle = t('Search ({keys})', { keys: shortcutText('app.search') })
  const { pinned, more } = usePages()
  return (
    <aside className={cn('glass flex h-full shrink-0 flex-col overflow-y-auto bg-surface p-3', className)}>
      <div className="mb-3 flex items-center gap-1 px-1.5">
        {/* The logo leads home. */}
        <NavLink to="/home" title={t('Home')} aria-label={t('Anemo, go to Home')}
          className="-m-1 flex min-w-0 flex-1 items-center gap-2 rounded-control p-1">
          <Logo className="h-7 w-7 shrink-0 text-accent pointer-coarse:h-9 pointer-coarse:w-9" />
          {/* The header holds four buttons (search, Inbox, Settings, close): the mark alone leaves them their touch size. */}
          <span className="sr-only">Anemo</span>
        </NavLink>
        {/* The search takes the screen, so the menu makes way for it. */}
        <button type="button" aria-label={t('Search')} title={searchTitle} onClick={() => { onClose(); openSearch(true) }}
          className="flex h-10 w-10 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text">
          <Search className="h-5 w-5" />
        </button>
        <HeaderLink to="/notifications" label={t('Inbox')} icon={<Inbox />} badge={<InboxBadge />} />
        <HeaderLink to="/settings" label={t('Settings')} icon={<Settings />} />
        <button type="button" aria-label={t('Close menu')} onClick={onClose}
          className="flex h-10 w-10 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text">
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Which chats are listed: All projects, Uncategorized, or a project (the Chats page's choice). */}
      <ScopeControl variant="field" page="chats" onNavigate={onClose} />

      <Button variant="primary" className="mt-2.5 w-full shrink-0 justify-center" icon={<Plus className="h-4 w-4" />} onClick={() => navigate('/')}>
        {t('New chat')}
      </Button>

      {/* The chats take all the free height and are the only thing that scrolls. */}
      <div className="flex min-h-36 flex-1 flex-col">
        <ConversationList />
        <NavLink to="/chats"
          className={({ isActive }) => cn(ROW, 'mt-1 shrink-0 pointer-coarse:h-11 pointer-coarse:text-lg', isActive ? ROW_ON : ROW_OFF)}>
          <span className="shrink-0 [&>svg]:h-4 [&>svg]:w-4"><MessagesSquare /></span>
          <span className="flex-1">{t('All chats')}</span>
          <ChevronRight className="h-3.5 w-3.5 text-subtle" />
        </NavLink>
      </div>

      {/* The pages fold into one bar that opens as a card (PagesFolder). */}
      <Divider className="-mx-3 my-2" />
      <ViewLinks onNavigate={onClose} />
      <PluginLinks onNavigate={onClose} />
      {/* The Inbox is an icon in this menu's header, so the card doesn't repeat it. */}
      <PagesFolder pages={[...pinned, ...more].filter((p) => p.to !== '/notifications')} onNavigate={onClose} />
    </aside>
  )
}
