/**
 * The phone's tab bar (spec 28 §3): the four tabs chosen in Settings > Pages (`phone_tabs`,
 * Home, Chats, Tasks and More by default) with the new-chat ＋ fixed in the middle. More
 * opens the launcher as a sheet from the bottom edge (MoreSheet). Phones only, and not on
 * a conversation, where the message box has the bottom edge.
 */
import { useRef, useState, type ReactNode } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Link, useLocation } from 'react-router'
import { warmPage } from './warmPages'
import { LayoutGrid, Plus } from 'lucide-react'
import { useToastLift } from '@/components/ui/useToastLift'
import { pageAt, type PhoneTab, useNavigation } from '@/features/settings/navigation'
import { cn } from '@/lib/cn'
import { placeTarget, useLastPlaces } from './lastPlaces'
import { t } from '@/lib/i18n'
import { openCapture } from '@/features/capture/captureStore'
import { LauncherContent } from './Launcher'
import { pageEntry } from './pageList'

const TAB = 'press relative flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium leading-none'
const ICON = 'relative flex h-6 items-center [&>svg]:h-5.5 [&>svg]:w-5.5'

/** Which tab the address belongs to: a new chat (`/`) is the ＋, a page that is no tab is More's. */
export function activeTab(pathname: string, tabs: readonly PhoneTab[]): PhoneTab | 'new' | undefined {
  if (pathname === '/') return 'new'
  const page = pageAt(pathname)
  if (page && tabs.includes(page)) return page
  return tabs.includes('more') ? 'more' : undefined
}

function TabLabel({ icon, label, badge }: { icon: ReactNode; label: string; badge?: ReactNode }) {
  return (
    <>
      <span className={ICON}>
        {icon}
        {badge && <span className="absolute -right-3 -top-1 scale-[0.8] empty:hidden">{badge}</span>}
      </span>
      <span className="w-full truncate px-0.5 text-center">{label}</span>
    </>
  )
}

/** Every page that is not a tab, as the launcher shows it, in a sheet from the bottom edge. */
export function MoreSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/35" />
        {/* .sheet: a pull bar on top, follows a pull down (useSheetSwipe); back closes it (useBackToClose). */}
        {/* No search field focused on opening a touch screen: the keyboard would cover half
            the sheet (spec 30); a tap on the field brings it. */}
        <RadixDialog.Content aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            if (window.matchMedia?.('(pointer: coarse)').matches) e.preventDefault()
          }}
          className="sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-panel border border-border bg-card px-4 pt-2 shadow-float focus:outline-none pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <RadixDialog.Title className="sr-only">{t('More')}</RadixDialog.Title>
          {/* Up and down only: a tile a little too wide must never make it scroll sideways. */}
          <div className="min-h-0 overflow-y-auto overflow-x-hidden pt-1">
            <LauncherContent narrow onNavigate={() => onOpenChange(false)} />
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

export function MobileTabBar() {
  const [more, setMore] = useState(false)
  // Notices rise above the tabs.
  const bar = useRef<HTMLElement>(null)
  useToastLift(bar)
  const { pathname } = useLocation()
  const tabs = useNavigation().phone_tabs
  const active = activeTab(pathname, tabs)
  // Each tab opens its section where you were, its list when you are in it (lastPlaces.ts).
  const places = useLastPlaces((s) => s.places)

  const tab = (id: PhoneTab) => {
    const on = active === id
    if (id === 'more') {
      return (
        <button key={id} type="button" aria-haspopup="dialog" aria-expanded={more} aria-current={on ? 'page' : undefined} onClick={() => setMore(true)}
          className={cn(TAB, on || more ? 'text-text' : 'text-muted')}>
          <TabLabel icon={<LayoutGrid />} label={t('More')} />
        </button>
      )
    }
    const page = pageEntry(id)
    return (
      <Link key={id} to={placeTarget(page.to, pathname, places)} aria-current={on ? 'page' : undefined} title={page.title ?? page.label}
        // Its code is on its way as the finger lands, before the tap ends (warmPages.ts).
        onPointerDown={() => warmPage(page.to)}
        className={cn(TAB, on ? 'text-text [&_svg]:text-accent' : 'text-muted')}>
        <TabLabel icon={page.icon} label={page.short ?? page.label} badge={page.badge} />
      </Link>
    )
  }

  return (
    <>
      <nav ref={bar} aria-label={t('Main')} className="tabbar shrink-0 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)]">
        <div className="flex h-14 items-stretch px-1">
          {tabs.slice(0, 2).map(tab)}
          {/* Capture, always in the middle: a modest accent button (spec 34). The sheet's
              "Ask Anemo" starts a new chat, with what was typed or empty. */}
          <button type="button" aria-label={t('Capture')} title={t('Capture: a task, an event, a note, or ask Anemo')}
            onClick={() => openCapture()} data-new-chat={active === 'new' || undefined}
            className="flex h-full min-w-0 flex-1 items-center justify-center">
            <span aria-hidden className={cn('flex h-10 w-14 items-center justify-center rounded-card bg-accent text-accent-contrast shadow-soft press',
              active === 'new' && 'ring-2 ring-accent-soft ring-offset-2 ring-offset-surface')}>
              <Plus className="h-5.5 w-5.5" strokeWidth={2.25} />
            </span>
          </button>
          {tabs.slice(2).map(tab)}
        </div>
      </nav>
      <MoreSheet open={more} onOpenChange={setMore} />
    </>
  )
}
