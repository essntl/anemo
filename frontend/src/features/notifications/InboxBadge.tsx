import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'
import { useInboxCount } from './useInboxCount'

/**
 * The Inbox's badge: amber with the number of things that wait for a decision
 * (approvals, questions, reviews, failed automations) while there are any; otherwise the
 * accent colour with the number of unread notifications. The tooltip names both.
 */
export function InboxBadge() {
  const { decisions, unread } = useInboxCount()
  if (!decisions && !unread) return null
  const shown = decisions || unread
  return (
    <span title={[decisions && plural(decisions, '{n} needs you', '{n} need you'), unread && t('{n} unread', { n: unread })].filter(Boolean).join(', ')}
      className={cn('flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold', decisions ? 'bg-warning text-white' : 'bg-accent text-accent-contrast')}>
      {shown > 99 ? '99+' : shown}
    </span>
  )
}
