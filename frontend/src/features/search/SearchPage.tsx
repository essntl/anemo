/**
 * Search results for everything in the workspace, grouped by kind. The query and
 * the chosen kind live in the URL (/search?q=otter&kind=task), so a result page
 * can be reloaded or linked. Documents and memories are also found by meaning
 * here when an embedding model is set up.
 */
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { type FormEvent, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Archive, ChevronRight, Search, Sparkles } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { EmptyState } from '@/components/ui/EmptyState'
import { cn } from '@/lib/cn'
import { formatWhen } from '@/lib/format'
import { msg, t } from '@/lib/i18n'
import { type SearchGroup, type SearchKind, useSearch } from './api'
import { FilterChips, FilterSuggestions } from './FilterChips'
import { SaveAsView } from '@/features/views/SaveAsView'
import { Highlighted } from './Highlighted'
import { kindInfo, KINDS } from './kinds'

function Group({ group, onShowAll }: { group: SearchGroup; onShowAll?: () => void }) {
  const info = kindInfo(group.kind)
  return (
    <section>
      <h2 className="mb-1.5 flex items-center gap-2 px-1 text-xs font-semibold uppercase tracking-wider text-subtle">
        <info.icon className="h-3.5 w-3.5" /> {t(info.label)}
      </h2>
      <div className="overflow-hidden rounded-card border border-border bg-card shadow-soft">
        {group.hits.map((hit) => (
          <Link key={hit.id} to={hit.url}
            className="flex items-start gap-3 border-t border-border px-4 py-2.5 first:border-t-0 press-row">
            <div className="min-w-0 flex-1">
              <div className="break-words text-base font-medium">{hit.title}</div>
              {hit.snippet && (
                <div className="mt-0.5 line-clamp-2 break-words text-sm text-muted"><Highlighted text={hit.snippet} /></div>
              )}
            </div>
            {hit.when && <span className="shrink-0 pt-0.5 text-xs text-subtle">{formatWhen(hit.when)}</span>}
          </Link>
        ))}
      </div>
      {group.has_more && onShowAll && (
        <button type="button" onClick={onShowAll} className="mt-1.5 px-1 text-sm text-accent hover:underline">
          {t('Show more {kind}', { kind: t(info.label).toLowerCase() })}
        </button>
      )}
    </section>
  )
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const kind = KINDS.find((k) => k.kind === params.get('kind'))?.kind ?? null
  const [typed, setTyped] = useState(q)
  // When the query in the URL changes (e.g. a new search from Ctrl+K), show it in the box.
  const [shownQuery, setShownQuery] = useState(q)
  if (shownQuery !== q) {
    setShownQuery(q)
    setTyped(q)
  }
  // One kind: a long list of it. Everything: the best few of each.
  const results = useSearch(q, { kinds: kind ? [kind] : undefined, limit: kind ? 50 : 6, mode: 'hybrid' })
  const groups = results.data?.groups ?? []
  const archivedGroups = results.data?.archived_groups ?? []
  const archivedCount = archivedGroups.reduce((n, g) => n + g.hits.length, 0)
  const [showArchived, setShowArchived] = useState(false)

  const show = (next: { q?: string; kind?: SearchKind | null }) => {
    const query = next.q ?? q
    const chosen = next.kind === undefined ? kind : next.kind
    setShowArchived(false)
    setParams({ ...(query ? { q: query } : {}), ...(chosen ? { kind: chosen } : {}) }, { replace: next.q === undefined })
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    show({ q: typed.trim() })
  }

  return (
    <PageBody>
      <PageHeader title={t('Search')} />
      <form onSubmit={submit} className="relative mb-3">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
        <input autoFocus={!q} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label={t('Search')}
          placeholder={t('Search chats, documents, tasks, files…')}
          className="h-11 w-full rounded-control border border-border bg-surface pl-10 pr-3 text-lg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft" />
      </form>
      <FilterSuggestions query={typed} onPick={(next) => setTyped(next)} />
      {results.data && (results.data.filters?.length ?? 0) > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <FilterChips filters={results.data.filters ?? []} className="flex-1" />
          {results.data.view && (results.data.filters ?? []).every((f) => f.ok) && <SaveAsView query={results.data.view} />}
        </div>
      )}

      <div className="mb-4 flex flex-wrap gap-1" role="tablist" aria-label={t('Kind of result')}>
        {[{ kind: null, label: msg('Everything') }, ...KINDS].map((k) => (
          <button key={k.label} type="button" role="tab" aria-selected={kind === k.kind} onClick={() => show({ kind: k.kind })}
            className={cn('h-8 rounded-full px-3 text-sm font-medium transition-colors pointer-coarse:h-10',
              kind === k.kind ? 'bg-accent-soft text-accent' : 'text-muted press-row hover:text-text')}>
            {t(k.label)}
          </button>
        ))}
      </div>

      {results.isError && <p className="text-sm text-error">{errorMessage(results.error)}</p>}
      {!q && (
        <EmptyState icon={<Search className="h-5 w-5" />} title={t('Search your workspace')}
          description={t('Chats, documents, memories, tasks, calendar events, files and automations. Press Ctrl+K anywhere for a quick search.')} />
      )}
      {q && results.isSuccess && groups.length === 0 && archivedCount === 0 && (
        <EmptyState icon={<Search className="h-5 w-5" />} title={t('Nothing found for “{query}”', { query: q })}
          description={kind ? t('Try “Everything”, or fewer words: every word has to match.') : t('Try fewer or different words: every word has to match.')} />
      )}
      <div className={cn('flex flex-col gap-5', results.isPlaceholderData && 'opacity-60')}>
        {groups.map((group) => (
          <Group key={group.kind} group={group} onShowAll={kind ? undefined : () => show({ kind: group.kind })} />
        ))}
        {archivedCount > 0 && (
          <section className="border-t border-border pt-3">
            <button type="button" aria-expanded={showArchived} onClick={() => setShowArchived((x) => !x)}
              className="flex items-center gap-1.5 rounded-control px-1 py-1 text-xs font-semibold uppercase tracking-wider text-muted hover:text-text">
              <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', showArchived && 'rotate-90')} />
              <Archive className="h-3.5 w-3.5" />
              {t('Archived')} <span className="font-normal tabular-nums">{archivedCount}</span>
            </button>
            {showArchived && (
              <div className="mt-3 flex flex-col gap-4 opacity-90">
                {archivedGroups.map((group) => (
                  <Group key={`archived:${group.kind}`} group={group} />
                ))}
              </div>
            )}
          </section>
        )}
      </div>
      {results.data?.by_meaning && (groups.length > 0 || archivedCount > 0) && (
        <p className="mt-4 flex items-center gap-1.5 text-xs text-muted">
          <Sparkles className="h-3.5 w-3.5" /> {t('Documents and memories were also searched by meaning, not only by these words.')}
        </p>
      )}
    </PageBody>
  )
}
