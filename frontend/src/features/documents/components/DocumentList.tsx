import { PageHeader } from '@/components/ui/PageHeader'
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { NavLink, useNavigate, useSearchParams } from 'react-router'
import { Archive, ArchiveRestore, ArrowDownUp, ArrowUpRight, Bot, ChevronRight, FileText, Folder, Layers, PenLine, Pin, PinOff, Plus, ShieldCheck, ShieldOff, Sparkles, Table2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { ActionMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { FilterField } from '@/components/ui/FilterField'
import { Button } from '@/components/ui/Button'
import { promptDialog } from '@/components/ui/dialogs'
import { Lingering } from '@/components/ui/Lingering'
import { Select } from '@/components/ui/Select'
import { toast } from '@/components/ui/toast'
import { type PropertyDefinition, useProperties, valueLabel } from '@/features/properties/api'
import { NewSketchDialog } from '@/features/sketch/NewSketchDialog'
import { cn } from '@/lib/cn'
import { formatAge, formatDateTime } from '@/lib/format'
import { msg, plural, rich, t } from '@/lib/i18n'
import { ARCHIVED, isFinished, type ListRow, listRows, PINNED, type Vocabulary } from '../listRows'
import { type GroupBy, OUTSIDE, type SortBy, useDocListStore, useListView } from '../docListStore'
import { type DocumentScope, useDocumentFilter } from '../useDocumentFilter'
import { useDocumentPins } from '../usePins'
import { TidyDialog } from './TidyDialog'
import { type DocumentSummary, type SketchLayout, useArchiveDocument, useCreateDocument, useDocuments, usePrefetchDocument, useSetDocumentProperty } from '../api'

const vocabulary = (d: PropertyDefinition | undefined): Vocabulary => (d?.options ?? []).map((o) => ({ slug: o.slug, label: o.label }))

/** The toolbar's menus: the full label in the list, a short one on the button. */
const GROUP_OPTIONS: Record<GroupBy, string> = {
  folder: msg('Group by folder'),
  type: msg('Group by type'),
  status: msg('Group by status'),
  changed: msg('Group by last change'),
}
const GROUP_SHORT: Record<GroupBy, string> = { folder: msg('Folder'), type: msg('Type'), status: msg('Status'), changed: msg('Last change') }
const SORT_OPTIONS: Record<SortBy, string> = { title: msg('Sort by title'), changed: msg('Sort by last change') }
const SORT_SHORT: Record<SortBy, string> = { title: msg('Title'), changed: msg('Recent') }
const TOOLBAR_MENU = 'h-7 gap-1 px-1.5 text-xs @min-[38rem]/docs:text-sm [&_svg]:h-3.5 [&_svg]:w-3.5 pointer-coarse:h-9'
const TOOLBAR_BUTTON = 'h-7 w-7 text-muted hover:text-text aria-pressed:text-subtle pointer-coarse:h-9 pointer-coarse:w-11 relative touch-target'

/**
 * The documents of the place being looked at, in groups (docs/specs/26-document-organisation.md):
 * Pinned first, then by folder, type, status or last change, then Archived (hidden by default
 * until toggled with the compact filter chip). New documents go into `currentFolder`.
 *
 * `?new=document` or `?new=sketch` in the address (the command palette) asks for a new one.
 */
export function DocumentList({ currentFolder, projectFolder, outside, search, overview }: DocumentScope & {
  currentFolder: string; overview?: boolean
}) {
  const navigate = useNavigate()
  const documents = useDocuments()
  const create = useCreateDocument()
  const prefetch = usePrefetchDocument()
  const archive = useArchiveDocument()
  const setProp = useSetDocumentProperty()
  const properties = useProperties()
  const pins = useDocumentPins()
  const place = pins.projectId ?? OUTSIDE
  const view = useListView(place)
  const changeView = useDocListStore((s) => s.change)
  const fold = useDocListStore((s) => s.fold)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [tidying, setTidying] = useState(false)

  const everything = documents.data?.documents
  const { all, matches, archivedCount, folders, folderFilter, query, setQuery, q } =
    useDocumentFilter(everything, view.folderFilter, { projectFolder, outside, search })
  const definitions = properties.data
  const byKey = useMemo(() => new Map((definitions ?? []).map((d) => [d.key, d])), [definitions])
  const { groupBy, sortBy, folded, hideArchived } = view
  const rows = useMemo(() => listRows(matches, {
    groupBy, sortBy, folded, hideArchived, pinned: pins.ids, openAll: Boolean(q),
    types: vocabulary(byKey.get('type')), statuses: vocabulary(byKey.get('status')),
  }), [matches, q, groupBy, sortBy, folded, hideArchived, pins.ids, byKey])
  const visible = useMemo(() => {
    if (!hideArchived) return matches
    const pinned = new Set(pins.ids)
    return matches.filter((d) => !isFinished(d) || pinned.has(d.id))
  }, [matches, hideArchived, pins.ids])
  const scroller = useRef<HTMLElement>(null)
  const estimateSize = useCallback((i: number) => (rows[i].kind === 'group' ? 30 : 56), [rows])
  const getItemKey = useCallback((i: number) => rows[i].key, [rows])
  // Only the rows in sight (and a few around them) are in the page: thousands of documents
  // scroll as smoothly as ten. Rows are measured as they show (two-line titles, density).
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize,
    getItemKey,
    overscan: 12,
  })

  // Up and down move between rows, also to rows not drawn yet (they are scrolled to first).
  const moveFocus = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-index]')
    if (!row) return
    const next = Number(row.dataset.index) + (e.key === 'ArrowDown' ? 1 : -1)
    if (next < 0 || next >= rows.length) return
    e.preventDefault()
    virtual.scrollToIndex(next, { align: 'auto' })
    const focus = (tries: number) => {
      const target = scroller.current?.querySelector<HTMLElement>(`[data-index="${next}"] [data-row-focus]`)
      if (target) target.focus()
      else if (tries > 0) requestAnimationFrame(() => focus(tries - 1))
    }
    focus(3)
  }

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0
  }, [q, place, folderFilter, groupBy, sortBy])

  const newDocument = async () => {
    const title = await promptDialog({ title: t('New document'), label: t('Title'), placeholder: t('e.g. Trip to Lisbon'), confirmLabel: t('Create') })
    if (!title) return
    create.mutate({ title, folder: folderFilter || currentFolder }, { onSuccess: (doc) => navigate(`/documents/${doc.id}`) })
  }
  const [newSketch, setNewSketch] = useState(false)
  const createSketch = (title: string, layout: SketchLayout) =>
    create.mutate({ title, folder: folderFilter || currentFolder, kind: 'sketch', layout }, {
      onSuccess: (doc) => {
        setNewSketch(false)
        navigate(`/documents/${doc.id}`)
      },
    })
  const [params, setParams] = useSearchParams()
  const asked = params.get('new')
  useEffect(() => {
    if (asked !== 'document' && asked !== 'sketch') return
    setParams((p) => { p.delete('new'); return p }, { replace: true })
    if (asked === 'sketch') setNewSketch(true)
    else void newDocument()
    // Once for each time it is asked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked])

  // Recent shortcuts and Tidy up share the active documents in this folder.
  const recent = useMemo(
    () => all.filter((d) => !isFinished(d)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [all],
  )

  const tidyIds = useMemo(() => recent.map((d) => d.id), [recent])

  const actionsFor = (doc: DocumentSummary): MenuAction[] => {
    const finished = isFinished(doc)
    const pinned = pins.isPinned(doc.id)
    const kept = Boolean(doc.properties?.keep_active)
    return [
      { label: pinned ? t('Unpin') : t('Pin to the top'), icon: pinned ? <PinOff /> : <Pin />, onSelect: () => pins.toggle(doc.id) },
      {
        label: kept ? t('Allow auto-archive') : t('Keep active'),
        icon: kept ? <ShieldOff /> : <ShieldCheck />,
        onSelect: () => setProp.mutate(
          { id: doc.id, key: 'keep_active', value: kept ? null : true },
          {
            onSuccess: () => toast({ message: kept ? t('“{title}” can auto-archive again.', { title: doc.title }) : t('“{title}” will stay active.', { title: doc.title }) }),
            onError: (err) => toast({ message: errorMessage(err) }),
          },
        ),
      },
      {
        label: finished ? t('Unarchive') : t('Archive'), icon: finished ? <ArchiveRestore /> : <Archive />,
        onSelect: () => archive.mutate({ id: doc.id, archived: !finished }, {
          onSuccess: () => toast({ message: finished ? t('“{title}” is active again.', { title: doc.title }) : t('“{title}” is archived.', { title: doc.title }) }),
          onError: (err) => toast({ message: errorMessage(err) }),
        }),
      },
    ]
  }

  return (
    <div className="@container/docs flex min-h-0 flex-1 flex-col">
      {/* The project chip (and so the project being looked at) leads the list, over its search. */}
      <PageHeader title={t('Documents')}
        count={documents.isSuccess ? plural(visible.length, '1 document', '{n} documents') : undefined}
        primary={
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0 text-muted hover:text-text"
              aria-label={t('Table view')} title={t('Table view')}
              onClick={() => { changeView(place, { displayMode: 'table' }); void navigate('/documents') }}>
              <Table2 className="h-4 w-4" />
            </Button>
            <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />}
              loading={create.isPending && !newSketch} onClick={() => void newDocument()}>
              <span className="max-md:sr-only">{t('New document')}</span>
            </Button>
          </div>
        }
        menu={[{ label: t('New sketch'), icon: <PenLine />, onSelect: () => setNewSketch(true) }]}
        chipsClassName="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3"
        chips={
          <FilterField role="textbox" label={t('Find by title')} placeholder={t('Filter by title or property…')}
            value={query} onChange={setQuery} className="w-full min-w-0 @min-[32rem]/docs:w-auto @min-[32rem]/docs:flex-1 @min-[32rem]/docs:max-w-md"
            onSubmit={visible.length === 1 ? () => void navigate(`/documents/${visible[0].id}`) : undefined} />
        } />
      <Lingering value={tidying}>{() => <TidyDialog ids={tidyIds} within={projectFolder ?? null} onClose={() => setTidying(false)} />}</Lingering>
      <Lingering value={newSketch}>
        {() => <NewSketchDialog busy={create.isPending} onCreate={createSketch} onClose={() => setNewSketch(false)} />}
      </Lingering>
      <div className="shrink-0 px-3 pb-2 pt-1">
        {/* Toolbar: Group, Sort, List/Table switcher, Tidy up. */}
        <div role="group" aria-label={t('List view')} className="flex flex-col gap-1 @min-[38rem]/docs:flex-row @min-[38rem]/docs:items-center @min-[38rem]/docs:justify-between @min-[38rem]/docs:gap-4">
          <div className="flex items-center gap-0.5 @min-[38rem]/docs:gap-2">
            <Select variant="ghost" aria-label={t('Group by')} value={groupBy} onValueChange={(v) => changeView(place, { groupBy: v as GroupBy })}
              title={t(GROUP_OPTIONS[groupBy])} className={TOOLBAR_MENU}
              icon={<Layers aria-hidden className="h-3.5 w-3.5 shrink-0" />}
              display={<span className="@max-[15rem]/docs:sr-only">{t(GROUP_SHORT[groupBy])}</span>}
              options={(Object.keys(GROUP_OPTIONS) as GroupBy[]).map((value) => ({ value, label: t(GROUP_OPTIONS[value]) }))} />
            <Select variant="ghost" aria-label={t('Sort')} value={sortBy} onValueChange={(v) => changeView(place, { sortBy: v as SortBy })}
              title={t(SORT_OPTIONS[sortBy])} className={TOOLBAR_MENU}
              icon={<ArrowDownUp aria-hidden className="h-3.5 w-3.5 shrink-0" />}
              display={<span className="@max-[15rem]/docs:sr-only">{t(SORT_SHORT[sortBy])}</span>}
              options={(Object.keys(SORT_OPTIONS) as SortBy[]).map((value) => ({ value, label: t(SORT_OPTIONS[value]) }))} />
            <div className="ml-auto flex items-center gap-0.5">
              <Button size="icon" variant="ghost" className={TOOLBAR_BUTTON} aria-label={t('Tidy up')} title={t('Tidy up: suggestions to organise these documents')}
                disabled={tidyIds.length === 0} onClick={() => setTidying(true)}>
                <Sparkles className="h-4 w-4" />
              </Button>
            </div>
          </div>
          {(archivedCount > 0 || !hideArchived || folders.length > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {folders.length > 0 && (
                <Select variant="ghost" aria-label={t('Folder')} value={folderFilter}
                  onValueChange={(v) => changeView(place, { folderFilter: v })}
                  className="h-8 max-w-36 gap-1 rounded-full border border-border bg-card px-2.5 text-sm [&_svg]:h-3 [&_svg]:w-3"
                  icon={<Folder aria-hidden className="h-3 w-3 shrink-0" />}
                  options={[{ value: '', label: t('All folders') }, ...folders.map((f) => ({ value: f, label: f }))]} />
              )}
              {(archivedCount > 0 || !hideArchived) && (
                <button type="button" aria-pressed={!hideArchived}
                  aria-label={hideArchived ? t('Show archived documents') : t('Hide archived documents')}
                  onClick={() => changeView(place, { hideArchived: !hideArchived })}
                  className={cn('press inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-2.5 text-sm font-medium transition-colors',
                    !hideArchived ? 'border-accent bg-accent-soft text-text' : 'bg-card text-muted hover:text-text')}>
                  <Archive className="h-3 w-3" />
                  <span>{t('Done & archived')}</span>
                  {archivedCount > 0 && <span className="tabular-nums">{archivedCount}</span>}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {overview && !q && recent.length > 3 && (
        <section aria-label={t('Recent documents')} className="hidden shrink-0 px-3 pb-4 pt-2 lg:[@media(min-height:680px)]:block">
          <h2 className="mb-2 text-base font-semibold">{t('Recent documents')}</h2>
          <div className="grid grid-cols-3 gap-3">
            {recent.slice(0, 3).map((doc) => (
              <button key={doc.id} type="button" onClick={() => void navigate(`/documents/${doc.id}`)}
                onPointerEnter={() => prefetch(doc.id)} onFocus={() => prefetch(doc.id)}
                className="group flex min-w-0 flex-col items-start gap-2 rounded-card border border-border bg-card p-3.5 text-left shadow-soft transition-colors hover:border-accent">
                <span className="flex w-full items-center gap-2 text-sm text-muted">
                  {doc.kind === 'sketch' ? <PenLine className="size-4 shrink-0 text-accent" /> : <FileText className="size-4 shrink-0 text-accent" />}
                  <span className="truncate">{doc.folder || t('Documents')}</span>
                  <time className="ml-auto shrink-0" dateTime={doc.updated_at} title={formatDateTime(doc.updated_at)}>{formatAge(doc.updated_at)}</time>
                  <ArrowUpRight className="size-4 shrink-0 group-hover:text-accent" />
                </span>
                <span className="line-clamp-2 wrap-anywhere text-base font-semibold leading-snug">{doc.title}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {(documents.error ?? create.error) && (
        <p className="px-3 text-sm text-error">{errorMessage(documents.error ?? create.error)}</p>
      )}
      <nav ref={scroller} onKeyDown={moveFocus} className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 @min-[38rem]/docs:border-t @min-[38rem]/docs:border-border @min-[38rem]/docs:pt-2">
        {documents.isSuccess && all.length === 0 && (
          <p className="mx-auto max-w-md wrap-anywhere px-2 py-6 text-center text-sm text-muted">
            {projectFolder
              ? rich('No documents in this project yet. They are Markdown files in <code>documents/{folder}</code>.', { code: (c) => <code className="font-mono">{c}</code> }, { folder: projectFolder })
              : outside && (everything?.length ?? 0) > 0
                ? t('No documents outside a project yet.')
                : rich('No documents yet. They are Markdown files in the <code>documents</code> folder of your workspace.', { code: (c) => <code className="font-mono">{c}</code> })}
          </p>
        )}
        {documents.isSuccess && all.length > 0 && rows.length === 0 && (
          <div className="mx-auto max-w-md wrap-anywhere px-2 py-6 text-center text-sm text-muted">
            <p>{t('No document matches.')}</p>
            {archivedCount > 0 && hideArchived && (
              <button type="button" onClick={() => changeView(place, { hideArchived: false })}
                className="mt-2 rounded-control px-3 py-2 font-medium text-text press-row">
                {t('Done & archived')} ({archivedCount})
              </button>
            )}
            {(q || folderFilter) && (
              <button type="button" onClick={() => {
                setQuery('')
                if (folderFilter) changeView(place, { folderFilter: '' })
              }} className="mt-2 rounded-control px-3 py-2 font-medium text-text press-row">
                {t('Clear filters')}
              </button>
            )}
          </div>
        )}
        <div className="relative w-full" style={{ height: virtual.getTotalSize() }}>
          {virtual.getVirtualItems().map((item) => {
            const row = rows[item.index]
            return (
              <div key={item.key} ref={virtual.measureElement} data-index={item.index}
                className="absolute left-0 top-0 w-full" style={{ transform: `translateY(${item.start}px)` }}>
                {row.kind === 'group' ? (
                  <GroupHeading row={row} groupBy={groupBy} first={item.index === 0} onToggle={() => fold(place, row.group, !row.folded)} />
                ) : (
                  <DocumentRow doc={row.doc} prefix={row.prefix} prefetch={prefetch} definitions={byKey}
                    actions={actionsFor(row.doc)} menuOpen={menuFor === row.doc.id}
                    onMenu={(open) => setMenuFor(open ? row.doc.id : null)} />
                )}
              </div>
            )
          })}
        </div>
      </nav>
    </div>
  )
}

function GroupHeading({ row, groupBy, first, onToggle }: {
  row: Extract<ListRow, { kind: 'group' }>; groupBy: GroupBy; first: boolean; onToggle: () => void
}) {
  const icon = row.group === PINNED ? <Pin className="h-3 w-3" />
    : row.group === ARCHIVED ? <Archive className="h-3 w-3" />
      : groupBy === 'folder' ? <Folder className="h-3 w-3" /> : null
  return (
    <button type="button" data-row-focus aria-expanded={!row.folded} onClick={onToggle}
      className={cn('flex w-full items-center gap-1.5 pointer-coarse:min-h-11 rounded-control px-2 pb-1 pt-2 text-left text-xs font-semibold uppercase tracking-wider text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-soft', !first && 'mt-2')}>
      <ChevronRight aria-hidden className={cn('h-3 w-3 shrink-0 transition-transform', !row.folded && 'rotate-90')} />
      {icon}
      <span className="min-w-0 truncate">{row.label}</span>
      {/* The count as a small pill, so it reads as a count and not as part of the name. */}
      <span className="ml-auto shrink-0 rounded-full bg-surface-hover px-1.5 text-xs font-semibold leading-4 tracking-normal tabular-nums">{row.count}</span>
    </button>
  )
}

/**
 * A document: its icon beside the first line of its title, the title on up to two lines
 * (a prefix the group shares is fainter), then one meta line, all of it from the left:
 * its status and type as chips, a robot when an agent changed it last, and how old the
 * last change is. Where the line is short the chips shorten (with an ellipsis); the robot
 * and the age always stay. A document without chips gets the same line, just shorter.
 */
function DocumentRow({ doc, prefix, prefetch, definitions, actions, menuOpen, onMenu }: {
  doc: DocumentSummary
  prefix: number
  prefetch: (id: string) => void
  definitions: Map<string, PropertyDefinition>
  actions: MenuAction[]
  menuOpen: boolean
  onMenu: (open: boolean) => void
}) {
  const props = doc.properties ?? {}
  const chip = (key: string) => {
    const value = props[key]
    if (typeof value !== 'string' || !value) return null
    return (
      <span key={key} className="min-w-0 max-w-full truncate whitespace-nowrap rounded-full bg-surface-hover px-1.5 font-medium leading-[18px] text-muted group-aria-[current=page]/row:bg-surface group-aria-[current=page]/row:text-text">
        {valueLabel(definitions.get(key), value)}
      </span>
    )
  }
  const chips = [isFinished(doc) ? null : chip('status'), chip('type')].filter(Boolean)
  return (
    <div className="group relative" onContextMenu={(e) => { e.preventDefault(); onMenu(true) }}>
      <NavLink to={`/documents/${doc.id}`} data-row-focus title={doc.title}
        onPointerEnter={() => prefetch(doc.id)} onFocus={() => prefetch(doc.id)}
        className={({ isActive }) =>
          cn('group/row flex items-start gap-2 rounded-control py-(--list-row-y) pl-2 pr-8 text-base leading-snug transition-colors',
            isActive ? 'bg-accent-soft text-text' : 'press-row')}>
        {/* As tall as one line of the title, so the icon sits in the middle of the first line. */}
        <span aria-hidden className="flex h-[1lh] shrink-0 items-center opacity-75">
          {doc.kind === 'sketch' ? <PenLine className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
        </span>
        {doc.kind === 'sketch' && <span className="sr-only">{t('Drawing sheet')}</span>}
        <span className="min-w-0 flex-1 @min-[38rem]/docs:flex @min-[38rem]/docs:items-center @min-[38rem]/docs:gap-4">
          <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere font-medium">
            {prefix > 0 && <span className="font-normal opacity-60">{doc.title.slice(0, prefix)}</span>}
            {doc.title.slice(prefix)}
          </span>
          <span className="mt-1 flex h-[18px] items-center gap-1.5 text-xs text-muted @min-[38rem]/docs:mt-0 @min-[38rem]/docs:max-w-[45%] @min-[38rem]/docs:text-sm">
            {chips.length > 0 && (
              <span className="flex min-w-0 gap-1">{chips}</span>
            )}
            {doc.last_editor === 'agent' && (
              <span className="flex shrink-0 items-center" title={t('Last changed by an agent')} aria-label={t('Last changed by an agent')}>
                <Bot className="h-3.5 w-3.5" />
              </span>
            )}
            <time dateTime={doc.updated_at} title={formatDateTime(doc.updated_at)} className="shrink-0 tabular-nums @min-[38rem]/docs:w-16 @min-[38rem]/docs:text-right">{formatAge(doc.updated_at)}</time>
          </span>
        </span>
      </NavLink>
      <ActionMenu actions={actions} label={t('Actions for {title}', { title: doc.title })} open={menuOpen} onOpenChange={onMenu}
        className="absolute right-0 top-0 h-8 w-8 opacity-0 focus:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100" />
    </div>
  )
}
