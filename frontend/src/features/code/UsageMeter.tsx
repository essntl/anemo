/**
 * The usage indicator (docs/specs/code-sessions.md §14): how much of the Claude
 * subscription's 5-hour and weekly windows a computer's jobs have used, and when each
 * resets, as of the newest `rate_limit_event`. Compact: a thin bar and a percentage per
 * window; the details (every window, its reset, when it was measured) in a popup that
 * opens on hover, on focus and on a tap, and closes with Escape.
 *
 * Spec 45: the popup's Refresh runs /usage on the computer (no model call), which brings
 * the windows up to date and lists "What's contributing"; under them the jobs' prompt-cache
 * hit rate of the last 24 hours and 7 days, with the tokens behind it.
 */
import { type FocusEvent, type PointerEvent, useId, useState } from 'react'
import { Gauge, Loader2, RotateCw } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useShortcut } from '@/hooks/useShortcut'
import { cn } from '@/lib/cn'
import { formatAgo, formatCount, formatDateTime, formatUpcoming } from '@/lib/format'
import { t } from '@/lib/i18n'
import { type CodeCache, useCodeCache, useCodeDevices, useCodeUsage, useRunCodeCommand } from './api'
import { lowHitHint, lowHitRate } from './codeCommands'
import { useCodeCommand } from './commandStore'
import { type CodeUsage, type UsageView, percent, usageOf, usageWindows, windowLabel } from './usage'

function describe(v: UsageView): string {
  const label = windowLabel(v.name)
  if (v.reset) return t('{window}: reset at {when}', { window: label, when: v.resetsAt ? formatDateTime(v.resetsAt.toISOString()) : '' })
  const used = v.used !== null ? percent(v.used) : t('unknown')
  return v.resetsAt
    ? t('{window}: {used} used, resets {when}', { window: label, used, when: formatDateTime(v.resetsAt.toISOString()) })
    : t('{window}: {used} used', { window: label, used })
}

function Window({ v }: { v: UsageView }) {
  const fill = v.limited ? 'bg-error' : v.warning ? 'bg-warning' : 'bg-accent'
  const shown = v.used === null ? 0 : Math.min(1, v.used)
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <span className="shrink-0 text-subtle">{windowLabel(v.name)}</span>
      <span role="meter" aria-label={describe(v)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(shown * 100)}
        className="relative h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-surface-2">
        <span className={cn('absolute inset-y-0 left-0 rounded-full', fill)} style={{ width: `${shown * 100}%` }} />
      </span>
      <span className={cn('shrink-0 tabular-nums', v.limited ? 'font-medium text-error' : v.warning ? 'text-warning' : 'text-text')}>
        {v.reset ? t('has reset') : v.used !== null ? percent(v.used) : '–'}
      </span>
      {/* The reset of a window that is nearly or fully used is what matters. */}
      {v.resetsAt && !v.reset && (v.limited || v.warning) && (
        <span className="min-w-0 truncate text-muted">{t('resets {when}', { when: formatUpcoming(v.resetsAt.toISOString()) })}</span>
      )}
    </span>
  )
}

/** The popup's line for a window: what is used and when it resets. */
function Detail({ v }: { v: UsageView }) {
  const when = v.resetsAt ? formatDateTime(v.resetsAt.toISOString()) : null
  return (
    <>
      <dt className="text-muted">{windowLabel(v.name)}</dt>
      <dd className="text-right tabular-nums">{v.reset ? t('has reset') : v.used !== null ? percent(v.used) : '–'}</dd>
      <dd className="col-span-2 -mt-0.5 text-xs text-subtle">
        {when ? (v.reset ? t('reset at {when}', { when }) : t('resets {when}', { when })) : t('reset time not known')}
      </dd>
    </>
  )
}

/** The jobs' prompt-cache hit rate of the last 24 hours and 7 days (spec 45 §2). */
function CacheStats({ windows }: { windows: CodeCache['windows'] }) {
  const shown = windows.filter((w) => w.hit_rate !== null && w.hit_rate !== undefined)
  if (!shown.length) return null
  const low = shown.some((w) => lowHitRate(w.hit_rate ?? null, w))
  return (
    <div data-testid="code-cache-stats" className="mt-2 border-t border-border pt-1.5">
      <p className="mb-1 font-medium">{t('Prompt cache')}</p>
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
        {shown.map((w) => (
          <div key={w.name} className="contents">
            <dt className="text-muted">{w.name === '24h' ? t('Last 24 hours') : t('Last 7 days')}</dt>
            <dd className={cn('text-right tabular-nums', lowHitRate(w.hit_rate ?? null, w) && 'font-medium text-warning')}>
              {t('{rate} hits', { rate: percent(w.hit_rate ?? 0) })}
            </dd>
            <dd className="col-span-2 -mt-0.5 text-xs text-subtle">
              {t('{input} input · {cached} cached · {written} written', {
                input: formatCount(w.input), cached: formatCount(w.cache_read), written: formatCount(w.cache_creation),
              })}
              {w.avg_context ? ` · ${t('{size} per request', { size: formatCount(w.avg_context) })}` : ''}
            </dd>
          </div>
        ))}
      </dl>
      {low && <p className="mt-1 text-xs text-muted">{lowHitHint()}</p>}
    </div>
  )
}

/** The last /usage's "What's contributing" blocks (spec 45 §1), shortly. */
function Contributing({ deviceId }: { deviceId: string }) {
  const blocks = useCodeCommand((s) => s.contributing[deviceId])
  if (!blocks?.length) return null
  return (
    <div data-testid="code-usage-contributing" className="mt-2 space-y-1.5 border-t border-border pt-1.5">
      <p className="font-medium">{t('What adds to it')}</p>
      {blocks.map((b) => (
        <div key={b.title}>
          <p className="text-muted">{b.title}</p>
          <ul className="list-disc space-y-0.5 pl-4 text-subtle">
            {b.lines.slice(0, 4).map((line) => <li key={line} className="break-words [overflow-wrap:anywhere]">{line}</li>)}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** One computer's usage. `name`: say which computer (when several report one). */
export function UsageMeter({ usage, name, className }: { usage: CodeUsage; name?: boolean; className?: string }) {
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const open = pinned || hovered
  const popupId = useId()
  const isAgy = usage.engine === 'antigravity'
  const cache = useCodeCache(open && !isAgy)
  const refresh = useRunCodeCommand()
  const setContributing = useCodeCommand((s) => s.setContributing)
  const device = useCodeDevices(open).data?.find((d) => d.id === usage.device_id)
  const canRefresh = Boolean(device?.online && device.start && device.commands)
  const runRefresh = () => refresh.mutate(
    { command: 'usage', device_id: usage.device_id, ...(isAgy ? { engine: 'antigravity' as const } : {}) },
    { onSuccess: (out) => { if (!isAgy) setContributing(out.device_id, out.contributing ?? []) } },
  )
  // Focus moving into the popup (its Refresh) keeps it open; leaving the whole meter closes it.
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPinned(false)
  }
  useShortcut('app.close', () => {
    setPinned(false)
    setHovered(false)
  }, { enabled: open })
  const { main, other } = usageWindows(usage)
  if (!main.length) return null
  // Hover is for a mouse only: a tap also sends pointer events, and would leave it open.
  const hover = (on: boolean) => (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse') setHovered(on)
  }
  const heading = isAgy ? t('Google AI subscription quota') : t('Claude subscription usage')
  return (
    <div data-testid="code-usage" className={cn('relative min-w-0', className)}
      onPointerEnter={hover(true)} onPointerLeave={hover(false)} onBlur={onBlur}>
      <button type="button" aria-expanded={open} aria-controls={open ? popupId : undefined}
        aria-describedby={open ? popupId : undefined}
        aria-label={[name ? usage.device_name : null, ...main.map(describe)].filter(Boolean).join('; ')}
        onClick={() => setPinned(!pinned)} onFocus={() => setPinned(true)}
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-1 py-0.5 text-left text-xs press-row">
        <Gauge aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-subtle" />
        {name && <span className="min-w-0 max-w-[8rem] truncate font-medium text-muted">{usage.device_name}</span>}
        {main.map((v) => <Window key={v.name} v={v} />)}
      </button>
      {open && (
        <div id={popupId} role="group" aria-label={heading}
          className="absolute left-0 top-full z-20 mt-1 max-h-[min(70vh,32rem)] w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-surface p-2.5 text-xs text-text shadow-float">
          <div className="mb-1.5 flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate font-medium">
              {name ? usage.device_name : heading}
            </p>
            {canRefresh && (
              <button type="button" onClick={runRefresh} disabled={refresh.isPending}
                title={t('Run /usage on {device} (no model call)', { device: usage.device_name })}
                className="press touch-target inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-0.5 text-muted hover:bg-surface-hover hover:text-text disabled:opacity-60">
                {refresh.isPending ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" /> : <RotateCw aria-hidden="true" className="h-3 w-3" />}
                {t('Refresh')}
              </button>
            )}
          </div>
          {refresh.isError && <p role="alert" className="mb-1.5 text-error">{errorMessage(refresh.error)}</p>}
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
            {[...main, ...other].map((v) => <Detail key={v.name} v={v} />)}
          </dl>
          {!isAgy && <Contributing deviceId={usage.device_id} />}
          {!isAgy && cache.data && <CacheStats windows={cache.data} />}
          <p className="mt-2 border-t border-border pt-1.5 text-xs text-muted">
            {usage.job_id
              ? t('Measured {ago} ({when}), when a job last reported it.', { ago: formatAgo(usage.observed_at), when: formatDateTime(usage.observed_at) })
              : t('Measured {ago} ({when}) with /usage.', { ago: formatAgo(usage.observed_at), when: formatDateTime(usage.observed_at) })}
          </p>
        </div>
      )}
    </div>
  )
}

/** Every computer's usage for the chosen engine, for the top of the job list; nothing while none has reported one. */
export function CodeUsageBar({ engine = 'claude' }: { engine?: 'claude' | 'antigravity' | 'opencode' }) {
  const usage = useCodeUsage()
  if (engine === 'opencode') return null
  const all = (usage.data ?? []).filter((u) => (u.engine ?? 'claude') === engine)
  if (!all.length) return null
  return (
    <div className="flex flex-col gap-1 px-1 pt-2">
      {all.map((u) => <UsageMeter key={`${u.device_id}:${u.engine ?? 'claude'}`} usage={u} name={all.length > 1} />)}
    </div>
  )
}

/** The usage of the job's computer, for the thread's header. */
export function JobUsage({ deviceId, engine = 'claude' }: { deviceId: string; engine?: 'claude' | 'antigravity' | 'opencode' }) {
  const usage = usageOf(useCodeUsage().data, deviceId, engine)
  return usage ? <UsageMeter usage={usage} className="mt-2" /> : null
}
