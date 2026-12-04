/**
 * The search box that opens with Ctrl+K (⌘K on a Mac) from anywhere: type to find
 * chats, documents, tasks and so on, or the name of a page to jump there.
 * Arrow keys move, Enter opens, Esc closes. Mounted once in AppLayout.
 *
 * It floats over the page like a spotlight: a large field in a raised, slightly
 * see-through panel. Before anything is typed it suggests three pages at a time and
 * moves on to the next three every few seconds.
 */
import { type KeyboardEvent, type ReactNode, useEffect, useState } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { useNavigate } from 'react-router'
import { Archive, ChevronRight, CornerDownLeft, ListPlus, type LucideIcon, Search, X } from 'lucide-react'
import { matchesShortcut, SHORTCUTS } from '@/features/shortcuts/registry'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useShortcut } from '@/hooks/useShortcut'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { useSearch } from './api'
import { Highlighted } from './Highlighted'
import { FilterChips, FilterSuggestions } from './FilterChips'
import { kindInfo } from './kinds'
import { useOffPages } from '@/features/settings/navigation'
import { matchingActions, openCaptureAfterClose } from './actions'
import { matchingPages, pageLabel } from './pages'
import { usePalette } from './paletteStore'
import { usePluginPalette } from '@/features/plugins/palette'

interface Item {
  key: string
  /** Shown above the first item of each section. */
  section: string
  icon?: LucideIcon
  /** An icon that is already drawn (a plugin's), instead of `icon`. */
  iconNode?: ReactNode
  title: string
  detail?: string
  to?: string
  /** An action instead of a page (start focus, next track, …). */
  run?: (navigate: (to: string) => void) => void
}

/** Suggested pages shown at once, and how long before the next ones take their place. */
const SUGGESTIONS = 3
const SUGGESTION_MS = 4000

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return debounced
}

/**
 * `placeOf`: where a page of the menus leads from here (the app's lastPlaces rule: where you
 * were in it, its list while you are in it), so "Go to" works as the rail does.
 */
export function CommandPalette({ placeOf = (to) => to }: { placeOf?: (to: string) => string }) {
  const { open, setOpen } = usePalette()

  // Ctrl+K / ⌘K toggles it from anywhere.
  useShortcut('app.search', () => setOpen(!usePalette.getState().open))

  const [session, setSession] = useState(0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setSession(session + 1)
  }

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/45 backdrop-blur-sm" />
        <RadixDialog.Content aria-describedby={undefined} data-command-palette=""
          className={cn(
            'pop fixed inset-x-3 top-[max(3.5rem,calc(env(safe-area-inset-top)+1rem))] z-50 mx-auto flex max-h-[min(72dvh,560px)] max-w-xl flex-col overflow-hidden focus:outline-none md:top-[14vh]',
            // Raised and slightly see-through, with a hairline of light along the edge.
            'rounded-3xl border border-border-strong bg-card/85 shadow-[0_28px_90px_-18px_rgb(0_0_0/0.65)] ring-1 ring-white/5 backdrop-blur-2xl palette-panel',
          )}>
          <RadixDialog.Title className="sr-only">{t('Search')}</RadixDialog.Title>
          {/* Remounted each time it opens, so it starts empty (but not while it closes,
              or the results would vanish before the closing animation). */}
          <PaletteBody key={session} onDone={() => setOpen(false)} placeOf={placeOf} />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

function PaletteBody({ onDone, placeOf }: { onDone: () => void; placeOf: (to: string) => string }) {
  const navigate = useNavigate()
  // It may open with text already typed (the launcher's search field hands it over).
  const [query, setQuery] = useState(() => usePalette.getState().query)
  const [selected, setSelected] = useState(0)
  const typed = query.trim()
  const results = useSearch(useDebounced(typed, 200), { limit: 4, mode: 'keyword' })

  // Nothing typed: suggested pages, three at a time, moving on every few seconds. It
  // waits while you point at them or move with the arrow keys, and people who asked
  // their system for less motion get the whole list instead.
  const offPages = useOffPages()
  const pages = matchingPages(typed, offPages)
  const still = useMediaQuery('(prefers-reduced-motion: reduce)')
  const cycling = typed === '' && !still
  const rounds = Math.ceil(pages.length / SUGGESTIONS)
  const [round, setRound] = useState(0)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!cycling || held) return
    const t = window.setInterval(() => setRound((r) => (r + 1) % rounds), SUGGESTION_MS)
    return () => window.clearInterval(t)
  }, [cycling, held, rounds])
  const shownPages = cycling ? pages.slice(round * SUGGESTIONS, (round + 1) * SUGGESTIONS) : pages.slice(0, typed ? 4 : 30)
  // Plugins' commands and pages: offered once something matching is typed.
  const fromPlugins = usePluginPalette(typed)

  const [showArchived, setShowArchived] = useState(false)
  const archivedItems: Item[] = (typed ? (results.data?.archived_groups ?? []) : []).flatMap((group) =>
    group.hits.map((hit) => ({
      key: `archived:${hit.kind}:${hit.id}`,
      section: t('Archived'),
      icon: kindInfo(hit.kind).icon,
      title: hit.title,
      detail: hit.snippet,
      to: hit.url,
    })),
  )

  const items: Item[] = [
    ...matchingActions(typed, offPages).map((a) => ({ key: `action:${a.label}`, section: t('Actions'), icon: a.icon, title: t(a.label), run: a.run })),
    ...fromPlugins.actions.map((a) => ({ ...a, section: t('Actions') })),
    ...shownPages.map((p) => ({ key: `page:${p.to}`, section: typed ? t('Go to') : t('Suggestions'), icon: p.icon, title: pageLabel(p), to: p.to })),
    ...fromPlugins.pages.map((p) => ({ ...p, section: t('Go to') })),
    ...(typed ? (results.data?.groups ?? []) : []).flatMap((group) =>
      group.hits.map((hit) => ({
        key: `${hit.kind}:${hit.id}`,
        section: t(kindInfo(hit.kind).label),
        icon: kindInfo(hit.kind).icon,
        title: hit.title,
        detail: hit.snippet,
        to: hit.url,
      })),
    ),
    ...(typed
      ? [
          { key: 'all', section: t('Search'), icon: Search, title: t('All results for “{query}”', { query: typed }), to: `/search?q=${encodeURIComponent(typed)}` },
          // What was typed, captured as a task, event or note (spec 34), read the same way.
          { key: 'capture', section: t('Capture'), icon: ListPlus, title: t('Capture “{query}”', { query: typed }), run: () => openCaptureAfterClose(typed) },
        ]
      : []),
  ]
  const active = Math.min(selected, Math.max(0, items.length - 1))

  const go = (item: Item) => {
    onDone()
    if (item.run) item.run((to) => void navigate(to))
    // A page of the menus opens where you were in it, as the rail does.
    else if (item.to) void navigate(item.key.startsWith('page:') ? placeOf(item.to) : item.to)
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (matchesShortcut(SHORTCUTS['search.move'], e)) {
      e.preventDefault()
      setHeld(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setSelected((active + step + items.length) % items.length)
    } else if (matchesShortcut(SHORTCUTS['search.open'], e) && items[active]) {
      e.preventDefault()
      go(items[active])
    }
  }

  return (
    <>
      <div className="flex items-center gap-3 px-4 md:px-5">
        <Search className="h-5 w-5 shrink-0 text-accent" />
        <input autoFocus value={query} placeholder={t('Search, or type a page name…')} aria-label={t('Search')}
          role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={items[active] ? `palette-${active}` : undefined}
          onChange={(e) => { setQuery(e.target.value); setSelected(0); setShowArchived(false) }} onKeyDown={onKeyDown}
          className="h-14 min-w-0 flex-1 bg-transparent text-xl placeholder:text-subtle focus:outline-none md:h-[3.75rem] md:text-xl" />
        {results.isFetching && typed && <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />}
        {/* Clears what was typed; with nothing typed it closes the search (handy on a phone). */}
        <button type="button" aria-label={query ? t('Clear the search') : t('Close the search')} onClick={() => (query ? setQuery('') : onDone())}
          className="press flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted hover:bg-surface-hover hover:text-text md:hidden">
          <X className="h-4 w-4" />
        </button>
        <kbd className="hidden shrink-0 rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-sans text-xs text-subtle md:block">esc</kbd>
      </div>
      {typed && ((results.data?.filters?.length ?? 0) > 0 || typed.includes(':')) && (
        <div className="flex flex-col gap-1.5 border-t border-border px-3 py-2">
          <FilterChips filters={results.data?.filters ?? []} />
          <FilterSuggestions query={query} onPick={(next) => { setQuery(next); setSelected(0) }} />
        </div>
      )}
      <ul id="palette-list" role="listbox" aria-label={t('Results')} className="min-h-0 flex-1 overflow-y-auto border-t border-border p-2"
        onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
        {items.map((item, i) => (
          // Suggestions get a new key each round, so the next three rise into place.
          <li key={cycling ? `${round}:${item.key}` : item.key} role="presentation"
            className={cn(cycling && 'animate-[rise-in_320ms_var(--ease-out)_backwards]')} style={cycling ? { animationDelay: `${i * 50}ms` } : undefined}>
            {(i === 0 || items[i - 1].section !== item.section) && (
              <div className="flex items-center px-2.5 pb-1.5 pt-2 text-xs font-semibold uppercase tracking-wider text-subtle">
                <span className="flex-1">{item.section}</span>
                {cycling && rounds > 1 && (
                  <span className="flex items-center gap-1" aria-hidden>
                    {Array.from({ length: rounds }, (_, n) => (
                      <span key={n} className={cn('h-1.5 rounded-full transition-all duration-(--motion-slow)', n === round ? 'w-4 bg-accent' : 'w-1.5 bg-border-strong')} />
                    ))}
                  </span>
                )}
              </div>
            )}
            <button type="button" id={`palette-${i}`} role="option" aria-selected={i === active}
              // Scrolls the selected row into view when moving with the arrow keys.
              ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              onMouseMove={() => setSelected(i)} onClick={() => go(item)}
              className={cn('flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors active:bg-surface-hover',
                i === active && 'bg-surface-hover shadow-soft')}>
              <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
                i === active ? 'bg-accent text-accent-contrast' : 'bg-accent-soft text-accent')}>
                {item.iconNode ?? (item.icon && <item.icon className="h-[18px] w-[18px]" />)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-lg font-medium">{item.title}</span>
                {item.detail && <span className="block truncate text-sm text-muted"><Highlighted text={item.detail} /></span>}
              </span>
              {i === active && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-subtle pointer-coarse:hidden" />}
            </button>
          </li>
        ))}
        {archivedItems.length > 0 && (
          <li role="presentation" className="mt-1 border-t border-border pt-1.5">
            <button type="button" aria-expanded={showArchived} onClick={() => setShowArchived((x) => !x)}
              className="flex w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-left text-xs font-semibold uppercase tracking-wider text-muted hover:bg-surface-hover hover:text-text">
              <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', showArchived && 'rotate-90')} />
              <Archive className="h-3.5 w-3.5" />
              <span>{t('Archived')}</span>
              <span className="font-normal tabular-nums">{archivedItems.length}</span>
            </button>
            {showArchived && (
              <div className="mt-1 flex flex-col gap-0.5 opacity-85">
                {archivedItems.map((item) => (
                  <button key={item.key} type="button" onClick={() => go(item)}
                    className="flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-surface-hover">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-muted">
                      {item.icon && <item.icon className="h-4 w-4" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-medium">{item.title}</span>
                      {item.detail && <span className="block truncate text-xs text-muted"><Highlighted text={item.detail} /></span>}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </li>
        )}
        {items.length === 0 && archivedItems.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">{t('Nothing found.')}</li>}
      </ul>
    </>
  )
}
