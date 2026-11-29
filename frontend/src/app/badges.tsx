// The Inbox's badge lives with the Inbox (Home's bell shows it too).
export { InboxBadge } from '@/features/notifications/InboxBadge'
import { useMemorySummary } from '@/features/memory/api'
import { useRunsSummary } from '@/features/runs/api'
import { plural, t } from '@/lib/i18n'

/** Agent runs that are working, or that wait for the user (approval or paused). */
export function RunsBadge() {
  const summary = useRunsSummary()
  const { active = 0, waiting = 0 } = summary.data ?? {}
  if (waiting) {
    return (
      <span title={t('{n} waiting for you', { n: waiting })}
        className="flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1.5 text-xs font-semibold text-white">
        {waiting}
      </span>
    )
  }
  if (active) return <span title={t('{n} running', { n: active })} className="h-2 w-2 animate-pulse rounded-full bg-accent" />
  return null
}

/** Memory suggestions waiting for the user's decision. */
export function MemoryBadge() {
  const pending = useMemorySummary().data?.pending ?? 0
  if (!pending) return null
  return (
    <span title={plural(pending, '{n} suggestion to review', '{n} suggestions to review')}
      className="flex h-5 min-w-5 items-center justify-center rounded-full bg-warning px-1.5 text-xs font-semibold text-white">
      {pending}
    </span>
  )
}
