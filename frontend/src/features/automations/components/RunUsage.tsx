/** What automation runs used: one run with its sub-agents (in the run log), and an
 * automation's total over the last 7 or 30 days (above it). */
import { useState } from 'react'
import { Link } from 'react-router'
import { RunStatusBadge } from '@/features/runs/components/RunStatusBadge'
import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'
import { type AutomationRun, useAutomationUsage } from '../api'
import { usageText, usageTitle } from '../usage'

/** A run's tokens and cost; its sub-agents, each with what it used, on a click. */
export function RunUsageLine({ run }: { run: AutomationRun }) {
  const [open, setOpen] = useState(false)
  const text = run.usage ? usageText(run.usage) : null
  const subagents = run.subagents ?? []
  if (!text) return null
  return (
    <>
      <span className="shrink-0 text-[12px] tabular-nums text-muted" title={usageTitle(run.usage!)}>{text}</span>
      {subagents.length > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="text-[12px] text-accent hover:underline">
          {plural(subagents.length, '{n} sub-agent', '{n} sub-agents')}
        </button>
      )}
      {open && (
        <ul className="flex basis-full flex-col gap-0.5 pl-34 text-[12.5px] text-muted max-md:pl-2" aria-label={t('Sub-agents')}>
          {subagents.map((s) => (
            <li key={s.run_id} className={cn('flex min-w-0 items-center gap-2', s.depth > 1 && 'pl-4')}>
              <RunStatusBadge status={s.status} />
              <Link to={`/runs/${s.run_id}`} className="min-w-0 flex-1 truncate hover:underline" title={s.task}>{s.task}</Link>
              <span className="shrink-0 tabular-nums" title={usageTitle(s.usage)}>{usageText(s.usage) ?? t('no tokens')}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const PERIODS = [7, 30] as const

/** "Last 7 days: 12 runs · 340k tokens · 290k cached · $0.42", with 7 and 30 days to pick. */
export function UsageTotals({ automationId }: { automationId: string }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7)
  const usage = useAutomationUsage(days)
  const mine = usage.data?.find((u) => u.automation_id === automationId)
  const text = mine ? usageText(mine.usage) : null
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-2 px-2 text-[12.5px] text-muted">
      <div role="group" aria-label={t('Period')} className="flex gap-0.5">
        {PERIODS.map((d) => (
          <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}
            className={cn('rounded-control px-1.5 py-0.5', days === d ? 'bg-surface-2 text-text' : 'hover:bg-surface-hover')}>
            {plural(d, 'Last {n} day', 'Last {n} days')}
          </button>
        ))}
      </div>
      <span className="tabular-nums" title={mine ? usageTitle(mine.usage) : undefined}>
        {usage.data === undefined
          ? t('Loading…')
          : mine && text
            ? `${plural(mine.runs, '{n} run', '{n} runs')} · ${text}`
            : t('Nothing used')}
      </span>
    </div>
  )
}
