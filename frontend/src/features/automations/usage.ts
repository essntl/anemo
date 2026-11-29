/**
 * What an automation run (or several) used, in words: tokens, the cached share and the
 * cost where it is known. A Claude subscription has no per-token price; then the run
 * says what it would have cost on the API, if Claude Code reported that.
 */
import { formatCost, formatCount } from '@/lib/format'
import { t } from '@/lib/i18n'
import type { RunUsage } from './api'

export const tokensOf = (u: RunUsage) => (u.input_tokens ?? 0) + (u.output_tokens ?? 0)

/** "41.2k tokens · 36k cached · $0.03"; null when it used none. */
export function usageText(u: RunUsage): string | null {
  const tokens = tokensOf(u)
  if (tokens === 0) return null
  const parts = [t('{n} tokens', { n: formatCount(tokens) })]
  if (u.cached_tokens) parts.push(t('{n} cached', { n: formatCount(u.cached_tokens) }))
  const cost = costText(u)
  if (cost) parts.push(cost)
  return parts.join(' · ')
}

/** The cost, or null when nothing of it is known. */
export function costText(u: RunUsage): string | null {
  if (u.cost_usd != null) return u.cost_unknown ? t('{cost} and more', { cost: formatCost(u.cost_usd) }) : formatCost(u.cost_usd)
  if (u.api_equivalent_cost_usd) return t('subscription (≈{cost} on the API)', { cost: formatCost(u.api_equivalent_cost_usd) })
  return null
}

/** The details on hover: input, output, cached and written tokens. */
export function usageTitle(u: RunUsage): string {
  return t('{input} in (cached: {cached} read, {written} written) · {output} out', {
    input: formatCount(u.input_tokens ?? 0),
    cached: formatCount(u.cached_tokens ?? 0),
    written: formatCount(u.cache_write_tokens ?? 0),
    output: formatCount(u.output_tokens ?? 0),
  })
}
