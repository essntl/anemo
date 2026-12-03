import { CheckCircle2, CircleAlert, Copy, Power } from 'lucide-react'
import { cn } from '@/lib/cn'
import { formatUpcoming } from '@/lib/format'
import { t } from '@/lib/i18n'
import { type AntigravityRunnerStatus, useAntigravityStatus } from '../api'

function Command({ text }: { text: string }) {
  return (
    <span className="mt-1 flex items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded-control bg-surface-2 px-2 py-1 font-mono text-xs">
        {text}
      </code>
      <button
        type="button"
        aria-label={t('Copy command')}
        title={t('Copy')}
        className="rounded-control p-1 text-muted press-row"
        onClick={() => void navigator.clipboard?.writeText(text)}
      >
        <Copy className="h-3.5 w-3.5" />
      </button>
    </span>
  )
}

function QuotaBars({ quota }: { quota: NonNullable<AntigravityRunnerStatus['quota']> }) {
  const buckets = (quota.groups ?? []).flatMap((g) =>
    (g.buckets ?? []).map((b) => ({
      key: `${g.id}:${b.id}`,
      label: b.name || (g.name && b.window ? `${g.name} (${b.window})` : b.id),
      remaining: typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null,
      resetTime: b.reset_time ?? null,
    })),
  )
  if (!buckets.length) return null
  return (
    <div data-testid="antigravity-quota" className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {buckets.map((b) => {
        const used = b.remaining !== null ? Math.max(0, Math.min(1, 1 - b.remaining)) : null
        const pct = used !== null ? Math.round(used * 100) : null
        const fill = pct !== null && pct >= 100 ? 'bg-error' : pct !== null && pct >= 80 ? 'bg-warning' : 'bg-accent'
        return (
          <span key={b.key} className="inline-flex items-center gap-1.5 tabular-nums">
            <span className="text-muted">{b.label}</span>
            {pct !== null && (
              <>
                <span
                  role="meter"
                  aria-label={t('{bucket}: {used}% used', { bucket: b.label, used: String(pct) })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  className="relative h-1.5 w-12 overflow-hidden rounded-full bg-surface-2"
                >
                  <span className={cn('absolute inset-y-0 left-0 rounded-full', fill)} style={{ width: `${pct}%` }} />
                </span>
                <span className={cn(pct >= 100 ? 'font-medium text-error' : pct >= 80 ? 'text-warning' : 'text-text')}>
                  {pct}%
                </span>
              </>
            )}
            {b.resetTime && (
              <span className="text-subtle">
                {t('resets {when}', { when: formatUpcoming(b.resetTime) })}
              </span>
            )}
          </span>
        )
      })}
    </div>
  )
}

/** Whether the agy-runner is running and signed in with a Google AI subscription,
 *  its quota windows when available, and the command to fix it when it is not. */
export function AntigravityStatus() {
  const status = useAntigravityStatus()
  const s = status.data
  if (!s) return <p className="text-sm text-muted">{t('Checking the agy-runner…')}</p>
  if (s.state === 'signed_in') {
    return (
      <div>
        <p className="flex items-center gap-1.5 text-sm text-success">
          <CheckCircle2 className="h-4 w-4 shrink-0" /> {t('Signed in with a Google AI subscription')}
          {s.cli_version ? <span className="text-muted">· Antigravity {s.cli_version}</span> : null}
        </p>
        {s.quota && <QuotaBars quota={s.quota} />}
      </div>
    )
  }
  if (s.state === 'not_signed_in') {
    return (
      <div className="text-sm">
        <p className="flex items-center gap-1.5 text-warning">
          <CircleAlert className="h-4 w-4 shrink-0" /> {t('Not signed in with a Google AI subscription')}
        </p>
        <p className="mt-1 text-muted">{t('Sign in once, from a terminal on the server:')}</p>
        <Command text={s.login_command} />
      </div>
    )
  }
  return (
    <div className="text-sm">
      <p className="flex items-center gap-1.5 text-error">
        <Power className="h-4 w-4 shrink-0" /> {t('The agy-runner is not running')}
      </p>
      <p className="mt-1 text-muted">{t('Start it, then sign in once:')}</p>
      <Command text={s.start_command} />
      <Command text={s.login_command} />
    </div>
  )
}
