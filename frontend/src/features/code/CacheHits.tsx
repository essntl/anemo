/**
 * Prompt-cache hit rates and a job's options (docs/specs/45-code-commands.md §2, §3).
 *
 *  - `CacheHits`: "92 %", in the warning colour under about 70 % (with enough input to
 *    say), the token counts behind it on hover. `hint`: the one-line hint under a low one.
 */
import { formatCount } from '@/lib/format'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { type CacheCounts, hitRate, lowHitHint, lowHitRate } from './codeCommands'
import { percent } from './usage'

export function CacheHits({ tokens, hint = false, className }: { tokens: CacheCounts | null | undefined; hint?: boolean; className?: string }) {
  const rate = hitRate(tokens)
  if (rate === null || !tokens) return null
  const low = lowHitRate(rate, tokens)
  const title = t('{cached} of {input} input tokens read from the cache ({written} written to it)', {
    cached: formatCount(tokens.cache_read ?? 0),
    input: formatCount((tokens.input ?? 0) + (tokens.cache_read ?? 0) + (tokens.cache_creation ?? 0)),
    written: formatCount(tokens.cache_creation ?? 0),
  })
  return (
    <span className={cn('inline-flex min-w-0 flex-col', className)}>
      <span data-testid="cache-hits" title={title} className={cn('tabular-nums', low && 'font-medium text-warning')}>
        {percent(rate)}
      </span>
      {hint && low && <span className="mt-0.5 max-w-prose text-xs font-normal text-muted">{lowHitHint()}</span>}
    </span>
  )
}
