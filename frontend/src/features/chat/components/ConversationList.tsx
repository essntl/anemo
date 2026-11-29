import { useEffect, useRef } from 'react'
import { NavLink, useMatch, useNavigate } from 'react-router'
import { Loader2, Star, Timer, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useScope } from '@/app/projectStore'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { toast } from '@/components/ui/toast'
import { useShiftHeld } from '@/hooks/useShiftHeld'
import { cn } from '@/lib/cn'
import { dayLabel } from '@/lib/format'
import { t } from '@/lib/i18n'
import { type Conversation, useConversations, useDeleteConversation, usePrefetchChat } from '../api'
import { useChatActions } from '../chatActions'
import { formatRemaining, useNow } from '../remaining'

/** How long a temporary chat has left, at a glance ("4m"). */
function TimeLeft({ expiresAt }: { expiresAt: string }) {
  const now = useNow(15_000)
  return (
    <span className="shrink-0 text-xs tabular-nums text-subtle group-hover:invisible" title={t('Deleted unless you keep it')}>
      {formatRemaining(new Date(expiresAt).getTime() - now, 'short')}
    </span>
  )
}

/** With Shift held: delete at once, without asking (for clearing out several chats). */
function QuickDelete({ conv }: { conv: Conversation }) {
  const remove = useDeleteConversation()
  const navigate = useNavigate()
  const open = useMatch(`/c/${conv.id}`) !== null
  return (
    <button type="button" aria-label={t('Delete {title} now', { title: conv.title })} title={t('Delete now (Shift is held)')}
      disabled={remove.isPending}
      onClick={() =>
        void remove.mutateAsync(conv.id).then(
          () => {
            if (open) void navigate('/')
          },
          (err: unknown) => toast({ message: errorMessage(err) }),
        )
      }
      className="absolute right-0 top-0 flex h-[calc(var(--nav-row-h)+0.25rem)] w-9 items-center justify-center rounded-control text-error opacity-0 hover:bg-error/12 focus:opacity-100 group-hover/list:opacity-100 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11">
      <Trash2 className="h-4 w-4" />
    </button>
  )
}

/** One chat in a list of chats: its title (a spinner while it runs), and its actions on hover. */
export function ChatRow({ conv, quickDelete }: { conv: Conversation; quickDelete: boolean }) {
  const actions = useChatActions(conv)
  const prefetch = usePrefetchChat()
  // The open chat stays in sight, also when it is further down than the list shows.
  const open = useMatch(`/c/${conv.id}`) !== null
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) row.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  return (
    <div ref={row} className="group relative">
      <NavLink
        to={`/c/${conv.id}`}
        onPointerEnter={() => prefetch(conv.id)}
        onFocus={() => prefetch(conv.id)}
        className={({ isActive }) =>
          cn(
            'flex h-[calc(var(--nav-row-h)+0.25rem)] items-center gap-2 rounded-control pl-3 pr-9 text-sm pointer-coarse:h-11 pointer-coarse:pr-11 pointer-coarse:text-lg',
            isActive ? 'bg-accent-soft font-medium text-text' : 'text-muted hover:bg-surface-hover hover:text-text',
          )
        }
      >
        {conv.active_run_id && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />}
        <span className="min-w-0 flex-1 truncate" title={conv.snippet ?? conv.title}>{conv.title}</span>
        {conv.temporary && conv.expires_at && !conv.active_run_id && <TimeLeft expiresAt={conv.expires_at} />}
      </NavLink>
      {quickDelete ? (
        <QuickDelete conv={conv} />
      ) : (
        // Hover (or keyboard focus) reveals the menu; touch screens always show it.
        <ActionMenu actions={actions} label={t('Actions for {title}', { title: conv.title })}
          className="absolute right-0 top-0 h-[calc(var(--nav-row-h)+0.25rem)] w-9 opacity-0 focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:h-11 pointer-coarse:w-11 pointer-coarse:opacity-100" />
      )}
    </div>
  )
}

type Group = { label: string; kind?: 'temporary' | 'favorites'; chats: Conversation[] }

/** Temporary chats first (they go soon), then favorites, then one group per day:
 *  Today, Yesterday, Past week, then dates.
 *  The server already sorts by latest message, so chats of one day are next to each other. */
function groupChats(all: Conversation[]): Group[] {
  const groups: Group[] = []
  const temporary = all.filter((c) => c.temporary)
  if (temporary.length) groups.push({ label: t('Temporary'), kind: 'temporary', chats: temporary })
  const favorites = all.filter((c) => c.pinned && !c.temporary)
  if (favorites.length) groups.push({ label: t('Favorites'), kind: 'favorites', chats: favorites })
  for (const chat of all.filter((c) => !c.pinned && !c.temporary)) {
    const label = dayLabel(chat.last_message_at)
    const last = groups[groups.length - 1]
    if (last && !last.kind && last.label === label) last.chats.push(chat)
    else groups.push({ label, chats: [chat] })
  }
  return groups
}

/**
 * The chats in the sidebar, for what the switcher shows: the chats in no project
 * (Uncategorized), those of one project, or all of them.
 * They take all the free height and scroll on their own. Finding a chat is up to the
 * search (Ctrl+K) or the All chats page; a filter here would only be a weaker copy.
 */
export function ConversationList() {
  const scope = useScope('chats')
  const conversations = useConversations('', scope.kind === 'project' ? { projectId: scope.project.id } : { noProject: scope.kind === 'uncategorized' })
  const all = conversations.data ?? []
  const groups = groupChats(all)
  // Holding Shift over the list puts a delete button on every chat (no confirmation).
  const shift = useShiftHeld()

  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col">
      <div aria-label={t('Chats')} className="group/list min-h-0 flex-1 overflow-y-auto">
        {groups.map((group) => (
          <section key={group.label}>
            <div className="glass-sticky sticky top-0 z-10 flex h-7 items-center gap-1 bg-surface px-3 text-xs font-semibold uppercase tracking-wider text-text/75">
              {group.kind === 'favorites' && <Star className="h-3 w-3" />}
              {group.kind === 'temporary' && <Timer className="h-3 w-3 text-accent" />} {group.label}
            </div>
            {group.chats.map((c) => <ChatRow key={c.id} conv={c} quickDelete={shift} />)}
          </section>
        ))}
        {conversations.data && all.length === 0 && (
          <p className="px-3 py-2 text-xs text-subtle">
            {scope.kind === 'project' ? t('No chats in {name} yet.', { name: scope.project.name }) : scope.kind === 'uncategorized' ? t('No chats outside a project yet.') : t('No chats yet.')}
          </p>
        )}
      </div>
    </div>
  )
}
