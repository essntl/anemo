/**
 * Property Table View over Documents: inspect and inline-edit frontmatter properties
 * across any folder or project scope without touching raw Markdown tables.
 *
 * Desktop & tablet (>= 640px): sticky-title scrollable table with sortable headers,
 * column visibility picker, and inline editors for all 6 property types.
 * Phone (< 640px): calm stacked property cards with inline editing and zero page overflow.
 */
import { useMemo, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Link, useNavigate } from 'react-router'
import {
  Archive, ArrowDown, ArrowUp, Check, Columns3, FileText, Folder, List, PenLine, Pin, Plus, Search, ShieldCheck, Table2, X,
} from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { promptDialog } from '@/components/ui/dialogs'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { Select } from '@/components/ui/Select'
import { toast } from '@/components/ui/toast'
import { type PropertyDefinition, type PropertyValue, useProperties, valueLabel } from '@/features/properties/api'
import { cn } from '@/lib/cn'
import { formatAge, formatDateTime } from '@/lib/format'
import { plural, t } from '@/lib/i18n'
import { type DocumentSummary, useCreateDocument, useDocuments, useSetDocumentProperty } from '../api'
import { OUTSIDE, useDocListStore, useListView } from '../docListStore'
import { isFinished } from '../listRows'
import { useDocumentPins } from '../usePins'

interface Props {
  projectFolder?: string
  outside?: string[]
}

function within(folder: string, parent: string) {
  return folder === parent || folder.startsWith(`${parent}/`)
}

function defaultColumns(docs: DocumentSummary[], definitions: PropertyDefinition[]): string[] {
  const present = new Set<string>()
  for (const d of docs) {
    for (const [k, v] of Object.entries(d.properties ?? {})) {
      if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0)) {
        present.add(k)
      }
    }
  }
  const cols: string[] = ['status', 'tags']
  for (const def of definitions) {
    if (def.key === 'status' || def.key === 'tags') continue
    if (present.has(def.key)) cols.push(def.key)
  }
  for (const k of present) {
    if (!cols.includes(k)) cols.push(k)
  }
  return cols
}

function compareDocs(a: DocumentSummary, b: DocumentSummary, key: string, desc: boolean): number {
  const dir = desc ? -1 : 1
  if (key === 'title') return dir * a.title.localeCompare(b.title, undefined, { numeric: true })
  if (key === 'updated_at') return dir * a.updated_at.localeCompare(b.updated_at)
  if (key === 'folder') return dir * a.folder.localeCompare(b.folder)
  const va = a.properties?.[key]
  const vb = b.properties?.[key]
  if (va === undefined || va === null || va === '') return vb === undefined || vb === null || vb === '' ? 0 : 1
  if (vb === undefined || vb === null || vb === '') return -1
  if (typeof va === 'number' && typeof vb === 'number') return dir * (va - vb)
  if (typeof va === 'boolean' && typeof vb === 'boolean') return dir * (Number(va) - Number(vb))
  const sa = Array.isArray(va) ? va.join(', ') : String(va)
  const sb = Array.isArray(vb) ? vb.join(', ') : String(vb)
  return dir * sa.localeCompare(sb, undefined, { numeric: true })
}

function CellEditor({
  doc,
  def,
  propKey,
  busy,
  onSave,
}: {
  doc: DocumentSummary
  def: PropertyDefinition | undefined
  propKey: string
  busy: boolean
  onSave: (value: PropertyValue | null) => void
}) {
  const raw = doc.properties?.[propKey]
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const label = def?.label ?? propKey

  // 1. Checkbox: instant single-click toggle.
  if (def?.type === 'checkbox') {
    const checked = Boolean(raw)
    return (
      <button type="button" disabled={busy} aria-pressed={checked}
        aria-label={t('{property} of {title}', { property: label, title: doc.title })}
        onClick={() => onSave(!checked)}
        className={cn(
          'press flex h-5 w-5 items-center justify-center rounded border transition-colors',
          checked ? 'border-accent bg-accent text-accent-contrast' : 'border-border-strong bg-surface hover:border-accent',
        )}>
        {checked && <Check className="h-3 w-3" />}
      </button>
    )
  }

  // 2. Select: compact inline dropdown.
  if (def?.type === 'select') {
    const val = typeof raw === 'string' ? raw : ''
    return (
      <Select variant="ghost" value={val}
        aria-label={t('{property} of {title}', { property: label, title: doc.title })}
        className="h-7 max-w-40 px-1.5 text-xs"
        onValueChange={(next) => onSave(next || null)}
        options={[{ value: '', label: '–' }, ...def.options.map((o) => ({ value: o.slug, label: o.label }))]} />
    )
  }

  // 3. Multi-select, text, date, number (or untyped custom key): click-to-edit popover.
  const openEditor = (next: boolean) => {
    setOpen(next)
    if (next) {
      setText(raw === null || raw === undefined || Array.isArray(raw) ? '' : String(raw))
    }
  }
  const display = raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)
    ? '–'
    : valueLabel(def, raw)

  const multi = def?.type === 'multi_select'
  const currentArr = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []
  const inputType = def?.type === 'date' ? 'date' : def?.type === 'number' ? 'number' : 'text'

  return (
    <Popover.Root open={open} onOpenChange={openEditor}>
      <Popover.Trigger asChild>
        <button type="button"
          aria-label={t('{property} of {title}', { property: label, title: doc.title })}
          className={cn('press inline-flex max-w-44 items-center truncate rounded-md px-1.5 py-1 text-left text-xs hover:bg-surface-hover',
            display === '–' ? 'text-subtle' : 'text-text')}>
          <span className="truncate">{display}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-60 rounded-panel border border-border bg-surface p-2 shadow-float">
          {multi && def ? (
            <div className="flex flex-col gap-1">
              <ul className="flex max-h-52 flex-col overflow-y-auto" aria-label={label}>
                {def.options.map((o) => {
                  const selected = currentArr.includes(o.slug)
                  return (
                    <li key={o.id}>
                      <button type="button" disabled={busy}
                        onClick={() => onSave(selected ? currentArr.filter((s) => s !== o.slug) : [...currentArr, o.slug])}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs press-row">
                        <Check className={cn('h-3.5 w-3.5 shrink-0', selected ? 'text-accent' : 'invisible')} />
                        <span className="min-w-0 flex-1 truncate">{o.label}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
              {def.open_vocabulary && (
                <form className="flex gap-1 border-t border-border pt-1.5"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const clean = text.trim()
                    if (!clean) return
                    onSave([...new Set([...currentArr, clean])])
                    setText('')
                  }}>
                  <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={t('New tag')} className="h-7 text-xs" />
                  <Button size="sm" type="submit" disabled={!text.trim() || busy}>{t('Add')}</Button>
                </form>
              )}
              {currentArr.length > 0 && (
                <button type="button" onClick={() => { onSave(null); setOpen(false) }}
                  className="mt-1 flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-error press-row">
                  <X className="h-3 w-3" /> {t('Clear')}
                </button>
              )}
            </div>
          ) : (
            <form className="flex flex-col gap-1.5" onSubmit={(e) => {
              e.preventDefault()
              const trimmed = text.trim()
              if (!trimmed) onSave(null)
              else onSave(def?.type === 'number' ? Number(trimmed) : trimmed)
              setOpen(false)
            }}>
              <div className="flex gap-1">
                <Input type={inputType} value={text} onChange={(e) => setText(e.target.value)} aria-label={label} className="h-8 text-xs" autoFocus />
                <Button size="sm" type="submit" disabled={busy}>{t('Save')}</Button>
              </div>
              {display !== '–' && (
                <button type="button" onClick={() => { onSave(null); setOpen(false) }}
                  className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-error press-row">
                  <X className="h-3 w-3" /> {t('Clear')}
                </button>
              )}
            </form>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function DocumentTableView({ projectFolder, outside }: Props) {
  const navigate = useNavigate()
  const documents = useDocuments()
  const properties = useProperties()
  const create = useCreateDocument()
  const setProp = useSetDocumentProperty()
  const pins = useDocumentPins()
  const place = pins.projectId ?? OUTSIDE
  const view = useListView(place)
  const changeView = useDocListStore((s) => s.change)

  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: string; desc: boolean }>({ key: 'updated_at', desc: true })

  const definitions = useMemo(() => properties.data ?? [], [properties.data])
  const byKey = useMemo(() => new Map(definitions.map((d) => [d.key, d])), [definitions])
  const outsideKey = outside && JSON.stringify(outside)

  const { scoped, folders, rows, hiddenCount } = useMemo(() => {
    const docs = documents.data?.documents ?? []
    const away = outsideKey === undefined ? undefined : (JSON.parse(outsideKey) as string[])
    const scoped = projectFolder
      ? docs.filter((d) => within(d.folder, projectFolder))
      : away
        ? docs.filter((d) => !away.some((f) => within(d.folder, f)))
        : docs
    const folders = [...new Set(scoped.map((d) => d.folder).filter(Boolean))].sort()
    const inFolder = view.folderFilter ? scoped.filter((d) => within(d.folder, view.folderFilter)) : scoped
    const hiddenCount = inFolder.filter(isFinished).length
    const visible = view.hideArchived ? inFolder.filter((d) => !isFinished(d)) : inFolder
    const q = query.trim().toLowerCase()
    const filtered = q
      ? visible.filter((d) => {
          if (d.title.toLowerCase().includes(q) || d.folder.toLowerCase().includes(q)) return true
          return Object.values(d.properties ?? {}).some((v) => String(v ?? '').toLowerCase().includes(q))
        })
      : visible
    const rows = [...filtered].sort((a, b) => compareDocs(a, b, sort.key, sort.desc))
    return { scoped, folders, rows, hiddenCount }
  }, [documents.data?.documents, projectFolder, outsideKey, view.folderFilter, view.hideArchived, query, sort])

  const columns = useMemo(
    () => view.tableColumns ?? defaultColumns(scoped, definitions),
    [view.tableColumns, scoped, definitions],
  )
  const allPropKeys = useMemo(() => {
    const keys = definitions.map((d) => d.key)
    for (const d of scoped) for (const k of Object.keys(d.properties ?? {})) if (!keys.includes(k)) keys.push(k)
    return keys
  }, [definitions, scoped])

  const toggleColumn = (key: string) => {
    const next = columns.includes(key) ? columns.filter((k) => k !== key) : [...columns, key]
    changeView(place, { tableColumns: next })
  }

  const saveCell = (doc: DocumentSummary, key: string, value: PropertyValue | null) => {
    const def = byKey.get(key)
    setProp.mutate(
      { id: doc.id, key, value, createValues: Boolean(def?.open_vocabulary) },
      { onError: (err) => toast({ message: errorMessage(err) }) },
    )
  }

  const newDocument = async () => {
    const title = await promptDialog({ title: t('New document'), label: t('Title'), placeholder: t('e.g. Client tracker'), confirmLabel: t('Create') })
    if (!title) return
    create.mutate(
      { title, folder: view.folderFilter || projectFolder || '' },
      { onSuccess: (doc) => navigate(`/documents/${doc.id}`) },
    )
  }

  const sortHeader = (key: string, label: string, extraClass?: string) => (
    <th key={key} scope="col" aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'}
      className={cn('whitespace-nowrap px-3 py-2 text-left text-xs font-semibold text-muted', extraClass)}>
      <button type="button" className="inline-flex items-center gap-1 hover:text-text"
        onClick={() => setSort({ key, desc: sort.key === key ? !sort.desc : false })}>
        {label}
        {sort.key === key && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  )

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="shrink-0 border-b border-border px-3 pb-3 pt-3 md:px-4">
        <PageHeader title={t('Documents')}
          count={documents.isSuccess ? plural(rows.length, '1 document', '{n} documents') : undefined}
          primary={
            <div className="flex items-center gap-1.5">
              <div className="inline-flex shrink-0 rounded-lg bg-surface-2 p-0.5" role="radiogroup" aria-label={t('Documents view')}>
                <button type="button" role="radio" aria-checked={false} onClick={() => changeView(place, { displayMode: 'list' })}
                  className="flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted hover:text-text">
                  <List className="h-3.5 w-3.5" /> <span className="max-sm:sr-only">{t('List')}</span>
                </button>
                <button type="button" role="radio" aria-checked={true} onClick={() => changeView(place, { displayMode: 'table' })}
                  className="flex h-7 items-center gap-1 rounded-md bg-surface px-2 text-xs font-medium text-text shadow-soft">
                  <Table2 className="h-3.5 w-3.5" /> <span className="max-sm:sr-only">{t('Table')}</span>
                </button>
              </div>
              <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} loading={create.isPending}
                onClick={() => void newDocument()}>
                <span className="max-md:sr-only">{t('New document')}</span>
              </Button>
            </div>
          }
          chipsClassName="flex flex-wrap items-center gap-2 pt-2"
          chips={
            <>
              <div className="relative min-w-44 flex-1 sm:max-w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
                <input value={query} onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('Filter by title or property…')} aria-label={t('Filter by title or property')}
                  className="h-8 w-full rounded-full border border-border/70 bg-surface pl-8 pr-3 text-xs focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft" />
              </div>
              {folders.length > 0 && (
                <Select variant="pill" aria-label={t('Folder')} value={view.folderFilter}
                  onValueChange={(v) => changeView(place, { folderFilter: v })}
                  icon={<Folder className="h-3.5 w-3.5 shrink-0" />}
                  options={[{ value: '', label: t('All folders') }, ...folders.map((f) => ({ value: f, label: f }))]} />
              )}
              {(hiddenCount > 0 || !view.hideArchived) && (
                <button type="button" aria-pressed={!view.hideArchived}
                  onClick={() => changeView(place, { hideArchived: !view.hideArchived })}
                  className={cn('press inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors',
                    !view.hideArchived ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface text-muted hover:text-text')}>
                  <Archive className="h-3.5 w-3.5" />
                  <span>{t('Done & archived')}</span>
                  {hiddenCount > 0 && <span className="tabular-nums">{hiddenCount}</span>}
                </button>
              )}
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button type="button"
                    className="press inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 text-xs font-medium text-muted hover:text-text">
                    <Columns3 className="h-3.5 w-3.5" /> {t('Columns')}
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content align="end" sideOffset={6} className="z-50 w-56 rounded-panel border border-border bg-surface p-2 shadow-float">
                    <div className="mb-1.5 px-2 text-xs font-semibold text-muted">{t('Visible properties')}</div>
                    <div className="flex max-h-60 flex-col overflow-y-auto">
                      {allPropKeys.map((key) => {
                        const on = columns.includes(key)
                        return (
                          <button key={key} type="button" onClick={() => toggleColumn(key)}
                            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs press-row">
                            <Check className={cn('h-3.5 w-3.5 shrink-0', on ? 'text-accent' : 'invisible')} />
                            <span className="truncate">{byKey.get(key)?.label ?? key}</span>
                          </button>
                        )
                      })}
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            </>
          } />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
        {rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted">
            {scoped.length === 0 ? t('No documents yet.') : t('No document matches.')}
          </p>
        ) : (
          <>
            {/* Tablet & desktop: sticky-title scrollable property table */}
            <div data-scroll-row className="hidden overflow-x-auto rounded-card border border-border bg-card shadow-soft sm:block">
              <table className="w-full min-w-[36rem] border-collapse text-sm">
                <thead className="border-b border-border bg-surface-2/60">
                  <tr>
                    {sortHeader('title', t('Title'), 'sticky left-0 z-10 bg-surface-2/95')}
                    {columns.map((key) => sortHeader(key, byKey.get(key)?.label ?? key))}
                    {sortHeader('updated_at', t('Updated'))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((doc) => (
                    <tr key={doc.id} className="press-row">
                      <td className="sticky left-0 z-10 max-w-64 bg-card px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          {doc.kind === 'sketch' ? <PenLine className="h-3.5 w-3.5 shrink-0 text-muted" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />}
                          <Link to={`/documents/${doc.id}`} className="min-w-0 flex-1 truncate font-medium hover:text-accent hover:underline">
                            {doc.title}
                          </Link>
                          {pins.isPinned(doc.id) && <Pin className="h-3 w-3 shrink-0 text-accent" aria-label={t('Pinned')} />}
                          {Boolean(doc.properties?.keep_active) && (
                            <span title={t('Keep active')}><ShieldCheck className="h-3 w-3 shrink-0 text-muted" /></span>
                          )}
                        </div>
                        {doc.folder && <div className="truncate pl-5 text-xs text-subtle">{doc.folder}</div>}
                      </td>
                      {columns.map((key) => (
                        <td key={key} className="px-2 py-1.5 align-middle">
                          <CellEditor doc={doc} def={byKey.get(key)} propKey={key} busy={setProp.isPending}
                            onSave={(v) => saveCell(doc, key, v)} />
                        </td>
                      ))}
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-subtle tabular-nums" title={formatDateTime(doc.updated_at)}>
                        {formatAge(doc.updated_at)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Phone (< 640px): calm stacked cards with inline editable properties, zero horizontal scroll */}
            <div className="flex flex-col gap-2.5 sm:hidden">
              {rows.map((doc) => (
                <div key={doc.id} className="rounded-2xl border border-border bg-card p-3">
                  <div className="flex items-start justify-between gap-2">
                    <Link to={`/documents/${doc.id}`} className="min-w-0 flex-1 truncate text-base font-medium hover:text-accent">
                      {doc.title}
                    </Link>
                    <time dateTime={doc.updated_at} className="shrink-0 text-xs text-subtle tabular-nums">
                      {formatAge(doc.updated_at)}
                    </time>
                  </div>
                  {doc.folder && <div className="mt-0.5 truncate text-xs text-muted">{doc.folder}</div>}
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    {columns.map((key) => (
                      <div key={key} className="flex items-center gap-1 text-xs">
                        <span className="text-muted">{byKey.get(key)?.label ?? key}:</span>
                        <CellEditor doc={doc} def={byKey.get(key)} propKey={key} busy={setProp.isPending}
                          onSave={(v) => saveCell(doc, key, v)} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
