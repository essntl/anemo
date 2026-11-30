import { useEffect, useRef, useState } from 'react'
import { NavLink, useMatch, useNavigate } from 'react-router'
import { Loader2, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { type Conversation, useDeleteConversation, usePrefetchChat } from '../api'
import { useChatActions } from '../chatActions'
import { formatRemaining, useNow } from '../remaining'

/** How long a temporary chat has left, at a glance ("4m"). Its clock ticks every 15 s; when the
 *  chat's five minutes start again (a new expiry), it counts from now, not from the last tick:
 *  a chat just answered showed "6m" until the clock caught up. */
export function TimeLeft({ expiresAt }: { expiresAt: string }) {
  const tick = useNow(15_000)
  const [since, setSince] = useState(() => ({ expiresAt, at: Date.now() }))
  if (since.expiresAt !== expiresAt) setSince({ expiresAt, at: Date.now() })
  const now = Math.max(tick, since.at)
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
            isActive ? 'bg-accent-soft font-medium text-text' : 'text-muted press-row hover:text-text',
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
