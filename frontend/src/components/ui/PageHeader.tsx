import { useContext, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@/lib/i18n'
import { ActionMenu, type MenuAction } from './ActionMenu'
import { ScopeChipContext } from './pageChips'
import { getSlots, subscribe } from './topBarSlots'

/**
 * A page's header, the same on every page (spec 28 §1):
 *
 * - `title` and `count` (a muted note after it: "13 open", "4 unread"), at the left of
 *   the app's top bar;
 * - `primary`, the page's one main button, and `menu`, everything else, as one "⋯"
 *   button, at the right of the top bar;
 * - `chips`, the page's filters, as a row at the top of the page (where <PageHeader> is
 *   placed in it), after the project chip of a page that filters by project.
 *
 * The top bar keeps them beside the Dynamic Island, so every page starts at the same
 * height and nothing moves when the Island appears. A title is never cut to nothing: it
 * may take two lines, and the buttons are icons on a phone.
 *
 * Not yet migrated pages pass their buttons as children (after the title's `before` and
 * `after`); `detail` is the old name of `count`.
 *
 * Where there is no top bar (a page rendered on its own, as in a test), it is all shown in
 * place instead. `inline` shows it in place too.
 */
export function PageHeader({ title, count, detail, chips, chipsClassName, primary, menu, menuLabel, before, after, inline = false, children }: {
  title: ReactNode
  /** A short muted note after the title: how many there are ("13 open"). Hidden on a phone. */
  count?: ReactNode
  /** @deprecated use `count`. */
  detail?: ReactNode
  /** The page's filters (pills, a segmented view switch), in a row at the top of the page. */
  chips?: ReactNode
  /** The chips row's classes, for a page whose top is not the content column (the documents list). */
  chipsClassName?: string
  /** The page's one main button (a `Button variant="primary"`). */
  primary?: ReactNode
  /** Everything else the page can do, in the "⋯" menu. */
  menu?: MenuAction[]
  /** The "⋯" button's name (default "Page actions"). */
  menuLabel?: string
  /** Controls right before and after the title (the calendar's previous and next). */
  before?: ReactNode
  after?: ReactNode
  inline?: boolean
  children?: ReactNode
}) {
  const { start, end } = useSyncExternalStore(subscribe, getSlots)
  const note = count ?? detail
  const heading = (
    <>
      {before}
      {/* Two lines before it is cut. On a phone it keeps room for a word or two whatever the
          buttons need; wider, where the count gives way first, a short title ("Code") is as
          wide as its word, without a gap before the count. */}
      <h1 className="line-clamp-2 min-w-[min(6rem,100%)] break-words text-xl font-bold leading-tight tracking-tight md:min-w-[min(3rem,100%)]">{title}</h1>
      {after}
      {note !== undefined && note !== null && note !== false && (
        <span data-page-count className="min-w-0 shrink-[4] truncate whitespace-nowrap text-base text-muted max-md:hidden">{note}</span>
      )}
    </>
  )
  const actions = menu?.length ? menu : null
  const buttons = children || primary || actions ? (
    <>
      {children}
      {primary}
      {actions && <ActionMenu actions={actions} label={menuLabel ?? t('Page actions')} />}
    </>
  ) : null
  const row = <PageChips className={chipsClassName}>{chips}</PageChips>

  if (inline || !start || !end) {
    return (
      <>
        {/* min-h: as tall with buttons as without, so the title doesn't move when they come and go. */}
        <div className="mb-4 flex min-h-10 items-center gap-2.5">
          {heading}
          {buttons && <div className="ml-auto flex shrink-0 items-center gap-1.5">{buttons}</div>}
        </div>
        {row}
      </>
    )
  }
  return (
    <>
      {createPortal(heading, start)}
      {buttons && createPortal(buttons, end)}
      {row}
    </>
  )
}

/**
 * The row of filter chips at the top of a page: the project chip first (on the pages that
 * filter by project), then the page's own. Nothing when there are none. <PageHeader> draws
 * it; a page without one (Home on a wide screen) can use it directly.
 */
export function PageChips({ children, className }: { children?: ReactNode; className?: string }) {
  const scope = useContext(ScopeChipContext)
  if (!scope && !children) return null
  return (
    <div role="group" aria-label={t('Filters')} data-page-chips
      className={className ?? 'mb-4 flex flex-wrap items-center gap-2'}>
      {scope}
      {children}
    </div>
  )
}
