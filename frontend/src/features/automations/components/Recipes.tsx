/**
 * Recipes on the Automations page (docs/specs/42-recipes.md): ready-made automations in plain
 * words, each with when it runs, the tools it may use and about what a run costs. "Set up"
 * opens the usual dialog, filled in; nothing runs until it is saved. Recipes already set up
 * (an automation of that name) are left out.
 */
import { Clock, Coins, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatCost, formatCount } from '@/lib/format'
import { t } from '@/lib/i18n'
import { type AutomationTemplate, PRICE_PER_MILLION } from '../templates'

/** "about 6k tokens a run · ≈ $0.005–$0.09": the range at a small and a large model's price. */
export function estimateText(tokens: number): string {
  const [low, high] = PRICE_PER_MILLION.map((price) => (tokens / 1_000_000) * price)
  return t('about {tokens} tokens a run · ≈ {low}–{high}', { tokens: formatCount(tokens), low: formatCost(low), high: formatCost(high) })
}

export function Recipes({ recipes, onPick }: { recipes: AutomationTemplate[]; onPick: (recipe: AutomationTemplate) => void }) {
  if (recipes.length === 0) return null
  return (
    <section aria-labelledby="automations-recipes" className="mt-(--card-gap) flex flex-col gap-(--stack-gap)">
      <div>
        <h2 id="automations-recipes" className="text-base font-semibold">{t('Recipes')}</h2>
        <p className="text-sm text-muted">{t('Ready-made automations. Set one up to see and change everything before it is saved.')}</p>
      </div>
      <div className="grid grid-cols-1 gap-(--stack-gap) md:grid-cols-2">
        {recipes.map((r) => (
          <Card key={r.name} className="flex flex-col gap-2 p-4" data-testid="recipe">
            <h3 className="text-base font-semibold">{t(r.name)}</h3>
            {r.description && <p className="text-sm text-muted">{t(r.description)}</p>}
            <ul className="flex flex-col gap-1 text-xs text-muted">
              {r.when && <li className="flex items-center gap-1.5"><Clock aria-hidden className="h-3.5 w-3.5 shrink-0" />{t(r.when)}</li>}
              {r.tools && (
                <li className="flex items-start gap-1.5">
                  <Wrench aria-hidden className="mt-px h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 wrap-anywhere"><span className="sr-only">{t('Tools:')} </span>{r.tools.map((tool) => <code key={tool} className="mr-1.5 font-mono">{tool}</code>)}</span>
                </li>
              )}
              {r.tokens && <li className="flex items-center gap-1.5"><Coins aria-hidden className="h-3.5 w-3.5 shrink-0" />{estimateText(r.tokens)}</li>}
            </ul>
            {r.after && <p className="text-xs text-muted">{t(r.after)}</p>}
            <Button size="sm" variant="secondary" className="mt-auto self-start" onClick={() => onPick(r)}>{t('Set up')}</Button>
          </Card>
        ))}
      </div>
    </section>
  )
}
