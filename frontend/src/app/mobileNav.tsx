/**
 * The top bar of a page. A phone's navigation is the tab bar along the bottom
 * (MobileTabBar); a conversation, which has no tab bar, has a back button and a
 * new-chat button in its own header.
 */
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router'
import { PAGE_INFO, type PageId } from '@/features/settings/navigation'
import { Settings, SquarePen } from 'lucide-react'
import { getColumn, subscribeColumn, topBarEnd, topBarStart } from '@/components/ui/topBarSlots'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'

const iconButton =
  'press relative flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-muted touch-target hover:bg-surface-hover hover:text-text'

export function NewChatButton({ className }: { className?: string }) {
  return (
    <Link to="/" aria-label={t('New chat')} className={cn(iconButton, 'md:hidden', className)}>
      <SquarePen className="h-5 w-5" />
    </Link>
  )
}

// Keep the wind motif inside the heading, clear of the scrolling content.
function HomeArtwork() {
  return (
    <svg aria-hidden className="home-wind pointer-events-none absolute inset-0 size-full" viewBox="0 0 1000 100" preserveAspectRatio="none">
      {Array.from({ length: 15 }, (_, i) => (
        <path key={i} d={`M 180 ${90 - 4 * i} C 375 ${-70 + 5 * i}, 470 ${167 - i * 4}, 649 ${55 - i * 3} S 879 ${14 + i * 9}, 1050 ${-16 + i * 8}`}
          fill="none" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  )
}

/**
 * The bar at the top of every page (a conversation has its own): the page's title and
 * count on the left and its buttons on the right (a page fills both with <PageHeader>),
 * with the middle kept free for the Dynamic Island, which floats over it (on a phone it
 * moves to the right end when the page has no buttons there). A phone has no menu button
 * here: the tab bar along the bottom is on every page that has this bar.
 *
 * While the page shows a content column (<PageBody>), the title and buttons line up with
 * it (the column is centred in the page, as is the Island). The project chip of a page
 * that filters by project is in the page's row of chips, not here (<PageChips>).
 * `phoneHidden`: the page has a header of its own on a phone (an open document, a Claude Code job).
 */
export function TopBar({ phoneHidden, place }: { phoneHidden?: boolean; place?: PageId | 'settings' }) {
  const Icon = place === 'settings' ? Settings : place && place !== 'home' ? PAGE_INFO[place].icon : null
  const column = useSyncExternalStore(subscribeColumn, getColumn)
  // Each half stops short of the Island while it shows (.island-clear-left in app.css).
  const half = 'island-clear-left flex min-w-0 flex-1 [--island-gap:0.5rem] md:[--island-gap:1.75rem]'
  return (
    // overflow-x-clip: a page's buttons can never make the window scroll sideways.
    // min-h: a title on two lines makes the bar taller rather than being cut.
    <header data-column={column ?? 'none'}
      className={cn('topbar relative flex min-h-14 shrink-0 items-center overflow-x-clip px-1.5 md:min-h-18 md:px-5 lg:px-8', phoneHidden && 'max-md:hidden')}>
      {place === 'home' && <HomeArtwork />}
      <div className={cn('relative flex min-w-0 flex-1 items-center gap-1 md:gap-3', column === 'content' && 'mx-auto max-w-content', column === 'wide' && 'mx-auto max-w-content-wide', column === 'chat' && 'mx-auto max-w-chat')}>
        <div className={cn(half, 'items-center gap-2.5 max-md:pl-2.5')}>
          {/* flex-1: the title's part takes the whole half. Sized by its content it came out
              narrower than the title and count need (the count of "1 running" showed "1"). */}
          {Icon && <span aria-hidden className="page-emblem hidden size-10 shrink-0 items-center justify-center rounded-xl md:flex"><Icon className="size-5" /></span>}
          <div ref={topBarStart} className="flex min-w-0 flex-1 items-center gap-2.5" />
        </div>
        {/* On a phone the buttons take the room they need, at their full width (the Island
            makes way for them, not they for it), and the title gets the rest. */}
        <div ref={topBarEnd} className={cn(half, 'ml-auto items-center justify-end gap-1.5 max-md:flex-none max-md:whitespace-nowrap max-md:pr-1 max-md:*:shrink-0')} />
      </div>
    </header>
  )
}
