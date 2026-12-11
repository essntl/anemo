import { useState } from 'react'
import { Link } from 'react-router'
import { AlertCircle, RefreshCw, Settings, Sparkles } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Markdown } from '@/components/ui/Markdown'
import { Select } from '@/components/ui/Select'
import { WidgetHeader } from '@/features/home/widgets/parts'
import type { WidgetLayout } from '@/features/home/layout'
import { cn } from '@/lib/cn'
import { formatAge, formatDateTime, formatWhen } from '@/lib/format'
import { t } from '@/lib/i18n'
import { type DailyBriefOut, useDailyBrief, useRefreshDailyBrief } from './api'

function BriefBody({ brief, running, error, compact = false }: {
  brief: DailyBriefOut | null
  running: boolean
  error: unknown
  compact?: boolean
}) {
  if (error) {
    return <p className="text-sm text-error">{errorMessage(error)}</p>
  }
  if (!brief && running) {
    return <p className="text-sm text-muted">{t('Preparing your Daily Brief…')}</p>
  }
  if (!brief) {
    return (
      <p className="text-sm text-muted">
        {t('Refresh for today’s summary or set up a morning schedule.')}
      </p>
    )
  }
  if (brief.status === 'failed') {
    return (
      <div className="flex items-start gap-2 rounded-control border border-error/30 bg-error/8 px-3 py-2 text-sm text-error">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">{brief.error || t('Daily Brief failed.')}</span>
      </div>
    )
  }
  if (brief.status === 'running' && !brief.content) {
    return <p className="text-sm text-muted">{t('Preparing your Daily Brief…')}</p>
  }
  return (
    <div className={cn('[&_.markdown]:text-sm [&_.markdown]:leading-6 [&_.markdown_p]:my-1 [&_.markdown_ul]:my-1', compact && 'max-h-52 overflow-y-auto')}>
      <Markdown text={brief.content} />
    </div>
  )
}

/** Home widget: concise 5-10 line Daily Brief with timestamp, Refresh now, and rolling last-7 switcher. */
export function DailyBriefWidget({ item }: { item: WidgetLayout }) {
  const briefQuery = useDailyBrief()
  const refresh = useRefreshDailyBrief()
  const [selectedId, setSelectedId] = useState<string>('')
  const data = briefQuery.data
  const history = (data?.history ?? []).filter((b) => b.status !== 'running' || b.content)
  const shown = (selectedId ? history.find((b) => b.id === selectedId) : null) ?? data?.latest ?? null
  const busy = Boolean(data?.running) || refresh.isPending
  const updatedAt = shown?.finished_at ?? shown?.created_at

  return (
    <>
      <WidgetHeader title={t('Daily Brief')} icon={<Sparkles />} to="/settings/daily-brief">
        {history.length > 1 && (
          <Select variant="ghost" aria-label={t('Past Daily Briefs')} value={selectedId || (shown?.id ?? '')}
            onValueChange={setSelectedId}
            className="h-7 max-w-32 px-1.5 text-xs"
            options={history.map((b, i) => ({
              value: b.id,
              label: i === 0 ? t('Latest') : formatWhen(b.finished_at ?? b.created_at),
            }))} />
        )}
        <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0" disabled={busy}
          aria-label={t('Refresh now')} title={t('Refresh now')}
          onClick={() => { setSelectedId(''); refresh.mutate() }}>
          <RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />
        </Button>
      </WidgetHeader>
      <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4', item.h === 1 && 'max-h-52')}>
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted empty:hidden">
          {updatedAt && (
            <time dateTime={updatedAt} title={formatDateTime(updatedAt)}>{formatAge(updatedAt)}</time>
          )}
          {shown?.urgent && <Badge tone="warning">{t('Needs attention')}</Badge>}
          {data?.next_run_at && !busy && (
            <span className="truncate">{t('Next: {when}', { when: formatWhen(data.next_run_at) })}</span>
          )}
        </div>
        <BriefBody brief={shown} running={busy} error={briefQuery.error ?? refresh.error} />
        {data && !data.enabled && !shown && !busy && (
          <Link to="/settings/daily-brief" className="press mt-3 inline-flex min-h-8 items-center gap-1.5 self-start rounded-control border border-border-strong bg-surface-2 px-3 text-sm font-medium text-text hover:bg-surface-hover pointer-coarse:min-h-10">
            <Settings className="size-3.5" aria-hidden /> {t('Configure')}
          </Link>
        )}
      </div>
    </>
  )
}

/** Compact Daily Brief card surfaced at the top of the Inbox when enabled or a brief exists. */
export function DailyBriefInboxCard() {
  const briefQuery = useDailyBrief()
  const refresh = useRefreshDailyBrief()
  const data = briefQuery.data
  if (!data || (!data.enabled && !data.latest)) return null
  const shown = data.latest
  const busy = data.running || refresh.isPending
  const updatedAt = shown?.finished_at ?? shown?.created_at

  return (
    <Card className="mb-4 p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="h-4 w-4 text-accent" /> {t('Daily Brief')}
        </span>
        {updatedAt && (
          <time dateTime={updatedAt} title={formatDateTime(updatedAt)} className="text-xs text-muted">
            {formatAge(updatedAt)}
          </time>
        )}
        {shown?.urgent && <Badge tone="warning">{t('Needs attention')}</Badge>}
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" disabled={busy}
            icon={<RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />}
            onClick={() => refresh.mutate()}>
            {t('Refresh now')}
          </Button>
          <Link to="/settings/daily-brief" aria-label={t('Daily Brief settings')}
            className="press flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-text">
            <Settings className="h-4 w-4" />
          </Link>
        </div>
      </div>
      <BriefBody brief={shown} running={busy} error={briefQuery.error ?? refresh.error} compact />
    </Card>
  )
}
