/**
 * The phone's tab bar (spec 28 §3): the four tabs chosen in Settings > Pages (`phone_tabs`,
 * Home, Chats, Tasks and More by default) with the new-chat ＋ fixed in the middle. More
 * opens the launcher as a sheet from the bottom edge (MoreSheet). Phones only, and not on
 * a conversation, where the message box has the bottom edge.
 */
import { useRef, useState, type ReactNode } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Link, useLocation } from 'react-router'
import { m } from 'motion/react'
import { spring } from '@/lib/motion'
import { warmOnIntent } from './warmPages'
import { LayoutGrid, Plus } from 'lucide-react'
import { useToastLift } from '@/components/ui/useToastLift'
import { pageAt, type PhoneTab, useNavigation } from '@/features/settings/navigation'
import { cn } from '@/lib/cn'
import { placeTarget, useLastPlaces } from './lastPlaces'
import { t } from '@/lib/i18n'
import { LauncherContent } from './Launcher'
import { pageEntry } from './pageList'

const TAB = 'press relative flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium leading-none transition-colors'
const ICON = 'relative flex h-7 items-center justify-center rounded-full px-3.5 [&>svg]:h-5 [&>svg]:w-5'

/** Which tab the address belongs to: a new chat (`/`) is the ＋, a page that is no tab is More's. */
export function activeTab(pathname: string, tabs: readonly PhoneTab[]): PhoneTab | 'new' | undefined {
  if (pathname === '/') return 'new'
  const page = pageAt(pathname)
  if (page && tabs.includes(page)) return page
  return tabs.includes('more') ? 'more' : undefined
}

function TabLabel({ icon, label, badge, active }: { icon: ReactNode; label: string; badge?: ReactNode; active?: boolean }) {
  return (
    <>
      <span className={cn(ICON, 'isolate')}>
        {active && <m.span aria-hidden layoutId="phone-active-tab" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-full bg-accent-soft" />}
        {icon}
        {badge && <span className="absolute right-0 -top-1 scale-[0.8] empty:hidden">{badge}</span>}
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
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
        {/* .sheet: a pull bar on top, follows a pull down (useSheetSwipe); back closes it (useBackToClose). */}
        {/* No search field focused on opening a touch screen: the keyboard would cover half
            the sheet (spec 30); a tap on the field brings it. */}
        <RadixDialog.Content aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            if (window.matchMedia?.('(pointer: coarse)').matches) e.preventDefault()
          }}
          className="sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[88dvh] flex-col rounded-t-panel border-t border-border bg-card px-3.5 pt-2 shadow-float focus:outline-none pb-[max(0.75rem,env(safe-area-inset-bottom))]">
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
          className={cn(TAB, on || more ? 'text-text [&_svg]:text-accent' : 'text-subtle')}>
          <TabLabel icon={<LayoutGrid />} label={t('More')} active={on || more} />
        </button>
      )
    }
    const page = pageEntry(id)
    const to = placeTarget(page.to, pathname, places)
    return (
      <Link key={id} to={to} aria-current={on ? 'page' : undefined} title={page.title ?? page.label}
        // Its code is on its way as the finger lands, before the tap ends (warmPages.ts).
        {...warmOnIntent(to)}
        className={cn(TAB, on ? 'text-text [&_svg]:text-accent' : 'text-subtle')}>
        <TabLabel icon={page.icon} label={page.short ?? page.label} badge={page.badge} active={on && !more} />
      </Link>
    )
  }

  return (
    <>
      <nav ref={bar} aria-label={t('Main')} className="tabbar shrink-0 border-t border-border/70 bg-surface pb-[env(safe-area-inset-bottom)]">
        <div className="flex h-14 items-stretch px-1.5">
          {tabs.slice(0, 2).map(tab)}
          {/* A new chat, always in the middle: a modest accent button. (Capture has N, Ctrl+K,
              the app icon's shortcuts and Save… on answers: spec 34, Artem's decision 2 Dec.) */}
          <Link to="/" aria-label={t('New chat')} title={t('New chat')} aria-current={active === 'new' ? 'page' : undefined}
            className="flex h-full min-w-0 flex-1 items-center justify-center">
            <span aria-hidden className={cn('brand-tile flex size-11 items-center justify-center rounded-2xl bg-accent text-accent-contrast shadow-soft press',
              active === 'new' && 'ring-2 ring-accent/35')}>
              <Plus className="size-6" strokeWidth={2.25} />
            </span>
          </Link>
          {tabs.slice(2).map(tab)}
        </div>
      </nav>
      <MoreSheet open={more} onOpenChange={setMore} />
    </>
  )
}
