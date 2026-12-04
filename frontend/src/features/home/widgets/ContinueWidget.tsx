import { Link } from 'react-router'
import { Loader2, MessagesSquare } from 'lucide-react'
import { useScope } from '@/app/projectStore'
import { useConversations } from '@/features/chat/api'
import { useProjects } from '@/features/tasks/api'
import { useNow } from '@/hooks/useNow'
import { formatAge } from '@/lib/format'
import { t } from '@/lib/i18n'
import { useEmptyNote } from '../emptyWidget'
import type { WidgetLayout } from '../layout'
import { WidgetHeader } from './parts'

/** How many chats it lists: the last three, one more for each row it is taller. */
const CHATS = [0, 3, 6, 9]

/** Continue: the chats talked in last (of the project shown), to pick up where you left off. */
export function ContinueWidget({ item }: { item: WidgetLayout }) {
  const scope = useScope()
  const projects = useProjects().data ?? []
  const count = CHATS[item.h] ?? 3
  const chats = useConversations('', {
    ...(scope.kind === 'project' ? { projectId: scope.project.id } : { noProject: scope.kind === 'uncategorized' }),
    limit: count,
  })
  const list = (chats.data ?? []).slice(0, count)
  const now = new Date(useNow())
  const empty = chats.isSuccess && list.length === 0
  // A phone folds it to one line while there is nothing.
  useEmptyNote(empty ? t('No chats yet.') : null)
  return (
    <>
      <WidgetHeader title={t('Continue')} icon={<MessagesSquare />}>
        <Link to="/chats" className="relative touch-target flex h-8 items-center px-1 text-sm font-medium text-accent hover:underline max-md:text-xs pointer-coarse:h-11">{t('All chats')}</Link>
      </WidgetHeader>
      <div className="flex-1 px-2 pb-3 max-md:pb-2">
        {empty && <p className="px-2 py-2 text-sm text-muted">{t('No chats yet.')}</p>}
        <ul className="max-md:divide-y max-md:divide-border/35">
          {list.map((chat) => {
            const color = projects.find((p) => p.id === chat.project_id)?.color
            return (
              <li key={chat.id}>
                <Link to={`/c/${chat.id}`} className="flex min-h-10 items-center gap-2.5 rounded-control px-2 py-1.5 press-row max-md:rounded-none max-md:py-2 pointer-coarse:min-h-11">
                  <span aria-hidden className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                    {chat.active_run_id
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin text-accent motion-reduce:animate-none" />
                      : <span className="h-2 w-2 rounded-full bg-accent" style={color ? { backgroundColor: color } : undefined} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-base max-md:text-sm max-md:font-medium">{chat.title}</span>
                  <span className="shrink-0 text-sm tabular-nums text-muted max-md:text-xs max-md:text-subtle">{formatAge(chat.last_message_at, now)}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      </div>
    </>
  )
}
