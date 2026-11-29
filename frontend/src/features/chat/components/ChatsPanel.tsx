/**
 * The Chats panel beside the rail (spec 28 §2): the chat list of the Chats place, with a
 * filter, the project chips and the chats in groups (Pinned, Today, Yesterday, This
 * week, Older). A chip filters the list and is the Chats page's project choice, so a
 * new chat started from here goes into that project.
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import { Plus, Search, Star, Timer } from 'lucide-react'
import { useProjectStore, useScope } from '@/app/projectStore'
import { Button } from '@/components/ui/Button'
import { useProjects } from '@/features/tasks/api'
import { useShiftHeld } from '@/hooks/useShiftHeld'
import { cn } from '@/lib/cn'
import { msg, t } from '@/lib/i18n'
import { type Conversation, useConversations } from '../api'
import { ChatRow } from './ConversationList'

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

function Chip({ on, label, color, onClick }: { on: boolean; label: string; color?: string; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick}
      className={cn('flex h-7 min-w-0 max-w-36 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium transition-colors pointer-coarse:h-9',
        on ? 'border-transparent bg-accent-soft text-accent' : 'border-border text-muted hover:border-border-strong hover:text-text')}>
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

export function ChatsPanel({ className }: { className?: string }) {
  const navigate = useNavigate()
  const scope = useScope('chats')
  const setProjectId = useProjectStore((s) => s.setProjectId)
  const setView = useProjectStore((s) => s.setView)
  const projects = (useProjects().data ?? []).filter((p) => !p.archived)
  const [filter, setFilter] = useState('')
  const [allChips, setAllChips] = useState(false)
  const q = useSettled(filter.trim())
  const conversations = useConversations(q, scope.kind === 'project' ? { projectId: scope.project.id } : { noProject: scope.kind === 'uncategorized' })
  const chats = conversations.data ?? []
  const groups = groupByAge(chats)
  // Holding Shift over the list puts a delete button on every chat (no confirmation).
  const shift = useShiftHeld()

  // The chosen project stays among the chips shown, also when it is past the first few.
  const chosen = scope.kind === 'project' ? scope.project.id : null
  const first = projects.slice(0, CHIPS)
  const shown = allChips ? projects : chosen && !first.some((p) => p.id === chosen) ? [...first, ...projects.filter((p) => p.id === chosen)] : first
  const hidden = projects.length - shown.length

  return (
    <section aria-label={t('Chats')} className={cn('flex h-full min-h-0 flex-col', className)}>
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{t('Chats')}</h2>
        <Button variant="primary" size="icon" aria-label={t('New chat')} title={t('New chat')} onClick={() => void navigate('/')}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
      <div className="shrink-0 px-3">
        <label className="flex h-9 items-center gap-2 rounded-control border border-border bg-surface-2 px-2.5 focus-within:border-accent pointer-coarse:h-11">
          <Search className="h-4 w-4 shrink-0 text-subtle" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Filter chats')} aria-label={t('Filter chats')}
            className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-subtle focus:outline-none" />
        </label>
        {projects.length > 0 && (
          <div role="group" aria-label={t('Project')} className="mt-2 flex flex-wrap gap-1.5">
            <Chip on={scope.kind === 'all'} label={t('All')} onClick={() => setView('all', 'chats')} />
            {shown.map((p) => (
              <Chip key={p.id} on={p.id === chosen} label={p.name} color={p.color}
                onClick={() => (p.id === chosen ? setView('all', 'chats') : setProjectId(p.id, 'chats'))} />
            ))}
            {hidden > 0 && <Chip on={false} label={t('+{n}', { n: hidden })} onClick={() => setAllChips(true)} />}
          </div>
        )}
      </div>
      <div className="group/list mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {groups.map(({ group, chats: inGroup }) => (
          <section key={group} aria-label={t(GROUP_LABELS[group])}>
            <div className="glass-sticky sticky top-0 z-10 flex h-8 items-center gap-1 bg-surface px-3 text-xs font-semibold uppercase tracking-wider text-subtle">
              {group === 'pinned' && <Star className="h-3 w-3" />}
              {group === 'temporary' && <Timer className="h-3 w-3 text-accent" />} {t(GROUP_LABELS[group])}
            </div>
            {inGroup.map((c) => <ChatRow key={c.id} conv={c} quickDelete={shift} />)}
          </section>
        ))}
        {conversations.data && chats.length === 0 && (
          <p className="px-3 py-2 text-sm text-subtle">
            {q ? t('No chats match “{q}”.', { q }) : scope.kind === 'project' ? t('No chats in {name} yet.', { name: scope.project.name }) : scope.kind === 'uncategorized' ? t('No chats outside a project yet.') : t('No chats yet.')}
          </p>
        )}
      </div>
    </section>
  )
}
