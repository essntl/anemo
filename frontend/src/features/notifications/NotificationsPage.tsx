/**
 * The Inbox, as an overview: first what needs the user (approvals, questions, reviews,
 * failed automations, overdue tasks), each with its main action in place; then what is
 * going on (Claude Code jobs, chats waiting for an event, running automations); then the
 * notifications by day. The line under the title counts each part and jumps to it.
 */
import type { ReactNode } from 'react'
import { Settings } from 'lucide-react'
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
  return (
    <a href={`#${to}`} onClick={(e) => { e.preventDefault(); document.getElementById(`${to}-title`)?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' }) }}
      className={cn('press relative touch-target inline-flex h-8 items-center bg-card gap-1.5 rounded-full border px-2.5 text-sm font-medium transition-colors hover:bg-surface-hover pointer-coarse:h-9',
        n > 0 ? 'border-border-strong text-text' : 'border-border text-muted')}>
      <span aria-hidden className={cn('h-2 w-2 rounded-full', n > 0 ? tone : 'bg-border-strong')} />
      {children}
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
        <Link to="/settings/notifications" title={t('Settings')} aria-label={t('Settings')}
          className="press relative flex size-10 items-center justify-center rounded-xl text-muted hover:bg-surface-hover hover:text-text touch-target">
          <Settings className="size-5" aria-hidden />
        </Link>
      </PageHeader>
      <nav aria-label={t('Inbox overview')} className="mb-4 flex flex-wrap gap-1.5">
        <Jump to="needs-you" n={needs.length} tone="bg-warning">{plural(needs.length, '{n} needs you', '{n} need you')}</Jump>
        <Jump to="in-progress" n={progress.items.length} tone="bg-accent">{t('{n} in progress', { n: progress.items.length })}</Jump>
        <Jump to="notifications" n={unread} tone="bg-accent">{t('{n} unread', { n: unread })}</Jump>
      </nav>

      <DailyBriefInboxCard />
      <div className={cn('min-w-0', !needs.length && !progress.items.length && 'md:grid md:grid-cols-2 md:gap-4')}>
        <NeedsYouSection rows={needs} />
        <InProgressSection items={progress.items} />
      </div>
      <NotificationList unread={unread} />
    </PageBody>
  )
}
