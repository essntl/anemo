import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Check, Lock, RefreshCw, Sparkles } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { Markdown } from '@/components/ui/Markdown'
import { Select } from '@/components/ui/Select'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { useModels } from '@/features/providers/api'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { cn } from '@/lib/cn'
import { formatAge, formatDateTime, formatWhen } from '@/lib/format'
import { msg, t } from '@/lib/i18n'
import {
  type DailyBriefMcpTool,
  type DailyBriefSettings,
  useDailyBrief,
  useDailyBriefMcpTools,
  useRefreshDailyBrief,
} from './api'

type Schedule = DailyBriefSettings['schedule']

const SCHEDULE_LABELS: Record<Schedule, string> = {
  daily: msg('Every day'),
  weekdays: msg('Weekdays only'),
  manual: msg('Manual only'),
}

export function DailyBriefSettingsPage() {
  const settings = useSettings()
  const save = useSaveSection('daily_brief')
  const models = useModels()
  const brief = useDailyBrief()
  const refresh = useRefreshDailyBrief()
  const mcpTools = useDailyBriefMcpTools()
  const s = settings.data?.daily_brief
  const [checksDraft, setChecksDraft] = useState<string | null>(null)

  const groupedMcp = useMemo(() => {
    const map = new Map<string, { serverName: string; tools: DailyBriefMcpTool[] }>()
    for (const tool of mcpTools.data ?? []) {
      const existing = map.get(tool.server_id)
      if (existing) existing.tools.push(tool)
      else map.set(tool.server_id, { serverName: tool.server_name, tools: [tool] })
    }
    return [...map.values()]
  }, [mcpTools.data])

  if (!s) return null

  const set = (patch: Partial<DailyBriefSettings>) => save.mutate({ ...s, ...patch })
  const usableModels = (models.data ?? []).filter((m) => m.enabled && m.provider_enabled)
  const extraChecks = checksDraft ?? s.extra_checks
  const checksDirty = checksDraft !== null && checksDraft !== s.extra_checks
  const selectedMcp = new Set(s.mcp_tools ?? [])
  const toggleMcp = (cap: string) => {
    const next = new Set(selectedMcp)
    if (next.has(cap)) next.delete(cap)
    else next.add(cap)
    set({ mcp_tools: [...next] })
  }
  const busy = Boolean(brief.data?.running) || refresh.isPending
  const latest = brief.data?.latest ?? null

  return (
    <div className="flex flex-col gap-(--card-gap)">
      <Card>
        <CardHeader
          title={t('Daily Brief')}
          description={t('A calm 5–10 line morning brief listing your top tasks, today’s events, and optional read-only checks. Never creates tasks or Markdown files.')}
        />
        <SettingRows>
          <SettingRow
            title={t('Enable Daily Brief')}
            description={t('Run automatically on your schedule, or refresh on demand from Home and Inbox.')}
            checked={s.enabled}
            onCheckedChange={(enabled) => set({ enabled })}
          />
          <SettingRow
            title={t('Schedule')}
            description={brief.data?.next_run_at ? t('Next run: {when}', { when: formatWhen(brief.data.next_run_at) }) : t('Choose when Daily Brief runs automatically.')}
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Select className="w-40" aria-label={t('Schedule')} value={s.schedule}
                  onValueChange={(v) => set({ schedule: v as Schedule })}
                  options={(Object.keys(SCHEDULE_LABELS) as Schedule[]).map((value) => ({
                    value,
                    label: t(SCHEDULE_LABELS[value]),
                  }))} />
                {s.schedule !== 'manual' && (
                  <Input type="time" className="w-auto" value={s.time} aria-label={t('Brief time')}
                    onChange={(e) => e.target.value && set({ time: e.target.value })} />
                )}
              </div>
            }
          />
          <SettingRow
            title={t('Model')}
            description={t('Defaults to your lightweight Background tasks model (or Chat model) with a strict short output cap.')}
            control={
              <Select className="w-56" aria-label={t('Model')} value={s.model_id ?? ''}
                onValueChange={(v) => set({ model_id: v || null })}
                options={[
                  { value: '', label: t('Background / Chat default') },
                  ...usableModels.map((m) => ({ value: m.id, label: m.display_name })),
                ]} />
            }
          />
          <SettingRow
            title={t('Send notification')}
            description={t('Post a short reminder when a scheduled Daily Brief finishes.')}
            checked={s.notify}
            onCheckedChange={(notify) => set({ notify })}
          />
          {s.notify && (
            <SettingRow
              title={t('Skip notification when quiet')}
              description={t('Only notify if something needs timely attention today; otherwise the brief waits calmly on Home.')}
              checked={s.skip_notify_if_quiet}
              onCheckedChange={(skip_notify_if_quiet) => set({ skip_notify_if_quiet })}
            />
          )}
        </SettingRows>
      </Card>

      <Card>
        <CardHeader
          title={t('Extra checks')}
          description={t('Plain-English items Daily Brief should check alongside your tasks and calendar (e.g. bookings, unpaid invoices, or recent project notes).')}
        />
        <CardBody className="flex flex-col gap-3">
          <textarea
            rows={3}
            value={extraChecks}
            onChange={(e) => setChecksDraft(e.target.value)}
            placeholder={t('e.g. Check artemk bookings and orders, and mention any open invoices.')}
            aria-label={t('Extra checks')}
            className="w-full rounded-control border border-border bg-surface px-3 py-2 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" variant="primary" disabled={!checksDirty} loading={save.isPending}
              onClick={() => save.mutate({ ...s, extra_checks: extraChecks }, { onSuccess: () => setChecksDraft(null) })}>
              {t('Save')}
            </Button>
            {save.isError && <span className="text-sm text-error">{errorMessage(save.error)}</span>}
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t('Read-only MCP tools')}
          description={t('Optional read-only tools Daily Brief may call for your extra checks. Mutating or write tools are never allowed.')}
        />
        <CardBody className="flex flex-col gap-3">
          {groupedMcp.length === 0 ? (
            <p className="text-sm text-muted">
              {t('No MCP servers with tools are connected yet.')}{' '}
              <Link to="/settings/mcp" className="text-accent underline">{t('Manage MCP servers')}</Link>
            </p>
          ) : (
            groupedMcp.map((group) => (
              <div key={group.serverName} className="flex flex-col gap-1.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-muted">{group.serverName}</div>
                <div className="flex flex-col divide-y divide-border rounded-control border border-border bg-surface">
                  {group.tools.map((tool) => {
                    const checked = selectedMcp.has(tool.capability)
                    return (
                      <button
                        key={tool.capability}
                        type="button"
                        disabled={!tool.read_only || save.isPending}
                        onClick={() => toggleMcp(tool.capability)}
                        className={cn(
                          'flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors',
                          tool.read_only ? 'press-row' : 'cursor-not-allowed opacity-55',
                        )}>
                        <span className={cn(
                          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border',
                          !tool.read_only
                            ? 'border-border bg-surface-2 text-subtle'
                            : checked
                              ? 'border-accent bg-accent text-accent-contrast'
                              : 'border-border-strong bg-surface',
                        )}>
                          {!tool.read_only ? <Lock className="h-2.5 w-2.5" /> : checked ? <Check className="h-3 w-3" /> : null}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                            <span className="truncate">{tool.tool_name}</span>
                            {!tool.read_only && <Badge>{t('Write tool blocked')}</Badge>}
                          </span>
                          {tool.description && (
                            <span className="mt-0.5 block line-clamp-2 text-xs text-muted">{tool.description}</span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title={t('Latest brief')}
          description={latest?.finished_at ? t('Updated {age}', { age: formatAge(latest.finished_at) }) : t('Run a brief now to preview your configuration.')}
          actions={
            <Button size="sm" variant="secondary" disabled={busy}
              icon={<RefreshCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} />}
              onClick={() => refresh.mutate()}>
              {t('Refresh now')}
            </Button>
          }
        />
        <CardBody>
          {refresh.isError && <p className="mb-2 text-sm text-error">{errorMessage(refresh.error)}</p>}
          {latest && latest.status === 'completed' ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <Sparkles className="h-3.5 w-3.5 text-accent" />
                {latest.finished_at && (
                  <time dateTime={latest.finished_at} title={formatDateTime(latest.finished_at)}>
                    {formatDateTime(latest.finished_at)}
                  </time>
                )}
                {latest.model_label && <span>· {latest.model_label}</span>}
                {latest.urgent && <Badge tone="warning">{t('Needs attention')}</Badge>}
              </div>
              <div className="[&_.markdown]:text-sm [&_.markdown]:leading-6">
                <Markdown text={latest.content} />
              </div>
            </div>
          ) : latest && latest.status === 'failed' ? (
            <p className="text-sm text-error">{latest.error || t('Daily Brief failed.')}</p>
          ) : busy ? (
            <p className="text-sm text-muted">{t('Preparing your Daily Brief…')}</p>
          ) : (
            <p className="text-sm text-muted">{t('No Daily Brief generated yet.')}</p>
          )}
        </CardBody>
      </Card>
    </div>
  )
}
