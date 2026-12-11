/**
 * The Chats panel beside the rail (spec 28 §2): the chat list of the Chats place, with a
 * filter, the project chips and the chats in groups (Pinned, Today, Yesterday, This
 * week, Older). A chip filters the list and is the Chats page's project choice, so a
 * new chat started from here goes into that project.
 *
 * `variant="page"`: a phone's Chats (spec 28 §3), the list full screen. The title and a
 * search button are in the top bar, the chips scroll sideways, and each chat is a taller
 * row with its time (and the matching text while searching); opening one pushes the chat,
 * whose back button returns here. A tablet upright (spec 28 §4) shows the same list,
 * with the filter field always there and New chat as the page's button (it has no ＋ tab).
 */
import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ListChecks, Loader2, Plus, Search, Star, Timer, X } from 'lucide-react'
import { useProjectStore, useScope } from '@/app/projectStore'
import { FilterField } from '@/components/ui/FilterField'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { type Project, useProjects } from '@/features/tasks/api'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { useShiftHeld } from '@/hooks/useShiftHeld'
import { cn } from '@/lib/cn'
import { formatListTime } from '@/lib/format'
import { msg, t } from '@/lib/i18n'
import { type Conversation, useConversations, usePrefetchChat } from '../api'
import { ChatRow } from './ChatRow'

/** How many project chips show before "+N". */
const CHIPS = 3

export type AgeGroup = 'temporary' | 'pinned' | 'today' | 'yesterday' | 'week' | 'older'

const GROUP_LABELS: Record<AgeGroup, string> = {
  temporary: msg('Temporary'),
  pinned: msg('Pinned'),
  today: msg('Today'),
  yesterday: msg('Yesterday'),
  week: msg('This week'),
  older: msg('Older'),
}
const ORDER: AgeGroup[] = ['temporary', 'pinned', 'today', 'yesterday', 'week', 'older']

/** Which group a chat goes in: temporary ones first (they go soon), starred ones, then by its last message (calendar days). */
export function ageGroup(chat: Pick<Conversation, 'temporary' | 'pinned' | 'last_message_at'>, now = new Date()): AgeGroup {
  if (chat.temporary) return 'temporary'
  if (chat.pinned) return 'pinned'
  const at = new Date(chat.last_message_at).getTime()
  const daysAgo = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime()
  if (at >= daysAgo(0)) return 'today'
  if (at >= daysAgo(1)) return 'yesterday'
  if (at >= daysAgo(7)) return 'week'
  return 'older'
}

/** The chats in their groups, in the order of ORDER; empty groups are left out. */
export function groupByAge<T extends Pick<Conversation, 'temporary' | 'pinned' | 'last_message_at'>>(chats: T[], now = new Date()): { group: AgeGroup; chats: T[] }[] {
  const by = new Map<AgeGroup, T[]>()
  for (const chat of chats) {
    const group = ageGroup(chat, now)
    by.set(group, [...(by.get(group) ?? []), chat])
  }
  return ORDER.filter((g) => by.has(g)).map((group) => ({ group, chats: by.get(group)! }))
}

function Chip({ on, label, color, large, onClick }: { on: boolean; label: string; color?: string; large?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn('flex min-w-0 shrink-0 items-center gap-1.5 rounded-full border font-medium transition-colors',
        // A phone's page: the area that takes a tap reaches into the gap around it (44px).
        large ? 'relative h-8 max-w-40 px-3 text-sm before:absolute before:inset-x-0 before:-inset-y-1.5' : 'relative h-7 max-w-36 px-2.5 text-sm touch-target pointer-coarse:h-9',
        on ? 'border-accent/50 bg-accent-soft text-text' : 'border-border/70 bg-surface-2/40 text-muted hover:border-border-strong hover:text-text')}>
      {color && <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />}
      <span className="truncate">{label}</span>
    </button>
  )
}

/** The text typed in the filter, a moment after the last key. */
function useSettled(value: string, ms = 200): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms)
    return () => window.clearTimeout(timer)
  }, [value, ms])
  return settled
}

/** A chat on a phone's Chats page: a dot (its project's colour; a spinner while it runs), its title and time, and the matching text while searching. */
function ListRow({ conv, project }: { conv: Conversation; project?: Project }) {
  const prefetch = usePrefetchChat()
  return (
    <Link to={`/c/${conv.id}`} onFocus={() => prefetch(conv.id)} onPointerDown={() => prefetch(conv.id)}
      className="flex min-h-14 items-start gap-3 border-b border-border/45 px-2.5 py-2.5 last:border-0 active:bg-surface-hover">
      <span aria-hidden className="mt-1.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center">
        {conv.active_run_id ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
          : project ? <span className="h-2 w-2 rounded-full" style={{ backgroundColor: project.color }} />
            : <span className="h-2 w-2 rounded-full border border-border-strong" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere text-base font-medium">{conv.title}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted">{formatListTime(conv.last_message_at)}</span>
        </span>
        {conv.snippet && <span className="mt-0.5 block truncate text-sm text-muted">{conv.snippet}</span>}
      </span>
    </Link>
  )
}

export function ChatsPanel({ className, variant = 'panel' }: { className?: string; variant?: 'panel' | 'page' }) {
  const page = variant === 'page'
  // A phone's page opens its filter field from a search button; a tablet's always has it.
  const phone = useDeviceClass().device === 'phone'
  const navigate = useNavigate()
  const scope = useScope('chats')
  const setProjectId = useProjectStore((s) => s.setProjectId)
  const setView = useProjectStore((s) => s.setView)
  const allProjects = useProjects().data ?? []
  const projects = allProjects.filter((p) => !p.archived)
  // Save only the list page's search in its history entry. Back brings the
  // results back without reopening a phone keyboard or changing the URL.
  const location = useLocation()
  const saved = page ? (location.state?.chatFilter as string | undefined) ?? '' : ''
  const [filter, setFilter] = useState(saved)
  // A phone's page: the filter field shows once the search button is pressed.
  const [searching, setSearching] = useState(Boolean(saved))
  const [allChips, setAllChips] = useState(false)
  const q = useSettled(filter.trim())
  useEffect(() => {
    if (page && q !== saved) {
      void navigate('.', { replace: true, state: { ...location.state, chatFilter: q } })
    }
  }, [page, q, saved, location.state, navigate])
  const conversations = useConversations(q, scope.kind === 'project' ? { projectId: scope.project.id } : { noProject: scope.kind === 'uncategorized' })
  const updating = conversations.isPlaceholderData || q !== filter.trim()
  const chats = conversations.data ?? []
  const groups = groupByAge(chats)
  // Holding Shift over the list puts a delete button on every chat (no confirmation).
  const shift = useShiftHeld()

  // The chosen project stays among the chips shown, also when it is past the first few.
  // A phone's chips scroll sideways: all of them.
  const chosen = scope.kind === 'project' ? scope.project.id : null
  const first = projects.slice(0, CHIPS)
  const shown = allChips || page ? projects : chosen && !first.some((p) => p.id === chosen) ? [...first, ...projects.filter((p) => p.id === chosen)] : first
  const hidden = projects.length - shown.length
  const projectOf = (c: Conversation) => (c.project_id ? allProjects.find((p) => p.id === c.project_id) : undefined)
  const manageParams = new URLSearchParams({ all: '1' })
  if (filter.trim()) manageParams.set('q', filter.trim())
  const manageLink = `/chats?${manageParams}`
  const closeSearch = () => {
    setSearching(false)
    setFilter('')
  }

  return (
    <section aria-label={t('Chats')} className={cn('flex min-h-0 flex-col', !page && 'h-full', className)}>
      {page ? (
        <PageHeader title={t('Chats')}
          // Inline project chips below already filter by project, so avoid duplicating the scope dropdown.
          hideScope={projects.length > 0}
          primary={!phone ? (
            <Button variant="primary" size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => void navigate('/')}>{t('New chat')}</Button>
          ) : (
            <button type="button" aria-label={searching ? t('Close the search') : t('Search chats')} aria-pressed={searching}
              onClick={() => (searching ? closeSearch() : setSearching(true))}
              className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text">
              {searching ? <X className="h-5 w-5" /> : <Search className="h-5 w-5" />}
            </button>
          )}
          // All chats with its filters, the archive and actions on several chats at once.
          menu={[{ label: t('Select and manage chats'), icon: <ListChecks />, onSelect: () => void navigate(manageLink) }]}
          // The panel has no padding of its own: the project chip starts where the title,
          // the search field and the list do (px-4), not at the screen's edge.
          chipsClassName="mb-2 flex flex-wrap items-center gap-2 px-4" />
      ) : (
        <div className="flex h-14 shrink-0 items-center gap-2 px-4">
          <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{t('Chats')}</h2>
          <Link to={manageLink} className="relative touch-target rounded-control px-2 py-1 text-sm font-medium press-row"
            title={t('Select and manage chats')}>{t('All chats')}</Link>
          <Button variant="primary" size="icon" aria-label={t('New chat')} title={t('New chat')} onClick={() => void navigate('/')}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
      )}
      <div className={cn('shrink-0', page ? 'px-4' : 'px-3')}>
        {(!page || searching || !phone) && (
          <FilterField label={t('Filter chats')} role="textbox" className={page ? 'mb-2' : 'pointer-fine:[&_input]:h-9'}
            value={filter} onChange={setFilter} autoFocus={page && phone && !saved} />
        )}
        {projects.length > 0 && (
          <div role="group" aria-label={t('Project')}
            className={cn('flex gap-1.5', page ? 'no-scrollbar -mx-4 overflow-x-auto px-4 py-1' : 'mt-2 flex-wrap')}>
            <Chip large={page} on={scope.kind === 'all'} label={t('All')} onClick={() => setView('all', 'chats')} />
            {shown.map((p) => (
              <Chip key={p.id} large={page} on={p.id === chosen} label={p.name} color={p.color}
                onClick={() => (p.id === chosen ? setView('all', 'chats') : setProjectId(p.id, 'chats'))} />
            ))}
            {hidden > 0 && <Chip on={false} label={t('+{n}', { n: hidden })} onClick={() => setAllChips(true)} />}
          </div>
        )}
      </div>
      <div aria-busy={updating} inert={updating} className={cn('group/list mt-1.5 min-h-0 flex-1 transition-opacity', updating && 'opacity-60', page ? 'px-3 pb-4' : 'overflow-y-auto px-2 pb-3')}>
        {groups.map(({ group, chats: inGroup }) => (
          <section key={group} aria-label={t(GROUP_LABELS[group])} className={cn(page && 'mb-3')}>
            <div className={cn('glass-sticky sticky top-0 z-10 flex h-8 items-center gap-1 px-2.5 text-xs font-semibold uppercase tracking-wider text-muted', page ? 'bg-bg' : 'bg-surface')}>
              {group === 'pinned' && <Star className="h-3 w-3" />}
              {group === 'temporary' && <Timer className="h-3 w-3 text-accent" />} {t(GROUP_LABELS[group])}
            </div>
            <div className={cn(page && 'rounded-2xl border border-border/50 bg-card/85 px-1')}>
              {inGroup.map((c) => (page ? <ListRow key={c.id} conv={c} project={projectOf(c)} /> : <ChatRow key={c.id} conv={c} quickDelete={shift} />))}
            </div>
          </section>
        ))}
        {conversations.data && chats.length === 0 && (
          <p className="px-3 py-2 text-sm text-muted">
            {q ? t('No chats match “{q}”.', { q }) : scope.kind === 'project' ? t('No chats in {name} yet.', { name: scope.project.name }) : scope.kind === 'uncategorized' ? t('No chats outside a project yet.') : t('No chats yet.')}
          </p>
        )}
      </div>
    </section>
  )
}
