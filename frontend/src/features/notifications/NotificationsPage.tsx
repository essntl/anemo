/**
 * The Inbox, as an overview: first what needs the user (approvals, questions, reviews,
 * failed automations, overdue tasks), each with its main action in place; then what is
 * going on (Claude Code jobs, chats waiting for an event, running automations); then the
 * notifications by day. The line under the title counts each part and jumps to it.
 */
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { useNeedsYou } from '@/features/home/useNeedsYou'
import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'
import { DailyBriefInboxCard } from '@/features/dailybrief/DailyBriefWidget'
import { useNotificationSummary } from './api'
import { InProgressSection } from './InProgressSection'
import { NeedsYouSection } from './NeedsYouSection'
import { NotificationList } from './NotificationList'
import { useInProgress } from './useInProgress'

function Jump({ to, n, tone, children }: { to: string; n: number; tone: string; children: ReactNode }) {
  const className = cn('inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-sm font-medium pointer-coarse:h-9',
    n > 0 ? 'border-border-strong text-text' : 'border-border text-muted')
  const label = (
    <>
      <span aria-hidden className={cn('h-2 w-2 rounded-full', n > 0 ? tone : 'bg-border-strong')} />
      {children}
    </>
  )
  // No dead links when a queue is empty. The notification history is
  // still useful even when every message has been read.
  if (!n && to !== 'notifications') return <span className="inline-flex items-center gap-1.5 px-1 text-sm text-muted">{label}</span>
  return (
    <a href={`#${to}-title`} className={cn(className, 'press relative touch-target transition-colors hover:bg-surface-hover')}
      onClick={(e) => {
        const heading = document.getElementById(`${to}-title`)
        if (!heading) return
        e.preventDefault()
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })
      }}>
      {label}
    </a>
  )
}

export function NotificationsPage() {
  // Memory suggestions are handled on the Memory page (and counted there), not in the Inbox.
  const needs = useNeedsYou().rows.filter((r) => r.kind !== 'memory')
  const progress = useInProgress()
  const unread = useNotificationSummary().data?.unread ?? 0

  return (
    // overflow-x-clip: whatever a section holds, the page itself never scrolls sideways.
    // (Rows that should scroll, like the kind chips, do so inside themselves.)
    <PageBody className="overflow-x-clip">
      <PageHeader title={t('Inbox')} count={unread > 0 ? t('{n} unread', { n: unread }) : undefined}>
        <Link to="/settings/notifications" className="relative touch-target rounded-control px-2 py-1 text-sm font-medium press-row">
          {t('Settings')}
        </Link>
      </PageHeader>
      <nav aria-label={t('Inbox overview')} className="mb-4 flex flex-wrap gap-1.5">
        <Jump to="needs-you" n={needs.length} tone="bg-warning">{plural(needs.length, '{n} needs you', '{n} need you')}</Jump>
        <Jump to="in-progress" n={progress.items.length} tone="bg-accent">{t('{n} in progress', { n: progress.items.length })}</Jump>
        <Jump to="notifications" n={unread} tone="bg-accent">{t('{n} unread', { n: unread })}</Jump>
      </nav>

      <DailyBriefInboxCard />
      <NeedsYouSection rows={needs} />
      <InProgressSection items={progress.items} />
      <NotificationList unread={unread} />
    </PageBody>
  )
}
