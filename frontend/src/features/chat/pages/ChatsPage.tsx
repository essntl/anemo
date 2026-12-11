/**
 * All chats in one place: search, filter by project, tag, favorites or archive, sort,
 * and change several at once. The project is the shared project chip's (the page's own project
 * picker beside it is gone, 30 Nov; an old ?project= link sets the chip once). The other
 * filters are kept in the URL (?q=…&tag=…&show=…&sort=…),
 * so a filtered view can be bookmarked.
 *
 * On a phone and a tablet upright (below 1024px, where no Chats panel sits beside the
 * page), /chats is the chat list itself (ChatsPanel as a page, spec 28 §3, §4); this page
 * opens from its ⋯ menu (/chats?all=1) or from any address with filters.
 */
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { Archive, ArchiveRestore, ChevronLeft, Clock, FolderInput, MessagesSquare, Plus, Star, StarOff, Tags, Trash2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { ActionMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { chooseDialog, confirmDialog, promptDialog } from '@/components/ui/dialogs'
import { FilterField } from '@/components/ui/FilterField'
import { EmptyState } from '@/components/ui/EmptyState'
import { Select } from '@/components/ui/Select'
import { type Project, useProjects } from '@/features/tasks/api'
import { useProjectStore, useScope } from '@/app/projectStore'
import { cn } from '@/lib/cn'
import { formatWhen } from '@/lib/format'
import { msg, plural, rich, t } from '@/lib/i18n'
import { AGES, ageRange } from '../age'
import { type BulkAction, type ChatFilters, type Conversation, useBulkChats, useChatTags, useConversations } from '../api'
import { useChatActions, useMoveChats } from '../chatActions'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { useBackLink } from '@/hooks/historyTrail'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { ChatsPanel } from '../components/ChatsPanel'

const PAGE = 50
const SORTS = [
  { value: 'recent', label: msg('Latest') },
  { value: 'created', label: msg('Newest') },
  { value: 'oldest', label: msg('Oldest') },
  { value: 'title', label: msg('Title A–Z') },
]
/** A list of choices with its labels in the current language. */
const translated = (options: { value: string; label: string }[]) => options.map((o) => ({ ...o, label: t(o.label) }))
const SHOW = [
  { value: '', label: msg('Active') },
  { value: 'favorites', label: msg('Favorites') },
  { value: 'archived', label: msg('Archived') },
]
/** One action for the selected chats: an outlined button; on a phone just its icon. */
function BulkButton({ label, icon, disabled, onClick }: { label: string; icon: ReactNode; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="relative flex h-8 items-center justify-center gap-1.5 rounded-control border border-border text-sm touch-target font-medium text-muted press-row hover:text-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted max-md:size-11 md:px-2.5 pointer-coarse:h-11 [&>svg]:h-3.5 [&>svg]:w-3.5">
      {icon}
      <span className="max-md:hidden">{label}</span>
    </button>
  )
}

function Row({ conv, project, selected, onToggle }: { conv: Conversation; project?: Project; selected: boolean; onToggle: () => void }) {
  const actions = useChatActions(conv)
  return (
    <div className={cn('flex items-center gap-2 border-b border-border px-2 py-1.5 last:border-0 md:px-3', selected && 'bg-accent-soft/50')}>
      <Checkbox checked={selected} onChange={onToggle} aria-label={t('Select {title}', { title: conv.title })} />
      <Link to={`/c/${conv.id}`} className="min-w-0 flex-1 rounded-control px-1 py-1 press-row md:grid md:grid-cols-[minmax(0,1fr)_auto] md:gap-x-3">
        <span className="flex items-center gap-1.5">
          {conv.pinned && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-warning" aria-label={t('Favorite')} />}
          <span className="line-clamp-2 min-w-0 wrap-anywhere text-base font-medium">{conv.title}</span>
        </span>
        <time dateTime={conv.last_message_at} className="mr-2 text-xs tabular-nums text-muted md:row-span-3 md:mr-0 md:self-center md:text-sm">{formatWhen(conv.last_message_at)}</time>
        <span className="mt-0.5 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 align-middle text-xs text-muted empty:hidden md:col-start-1 md:text-sm">
          {project && (
            <span className="flex min-w-0 max-w-full items-center gap-1">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: project.color }} />
              <span className="truncate" title={project.name}>{project.name}</span>
            </span>
          )}
          {conv.tags.map((tag) => <span key={tag} className="max-w-full truncate" title={tag}>#{tag}</span>)}
          {conv.archived && <Badge>{t('Archived')}</Badge>}
        </span>
        {conv.snippet && <span className="mt-0.5 block truncate text-sm text-muted md:col-start-1">{conv.snippet}</span>}
      </Link>
      <ActionMenu actions={actions} label={t('Actions for {title}', { title: conv.title })} />
    </div>
  )
}

/**
 * Whether /chats is the plain chat list (the Chats panel as a page): below 1024px, where no
 * panel sits beside the page, unless the address asks for All chats (?all=1, filters).
 */
export function showsChatList(wide: boolean, params: URLSearchParams): boolean {
  return !wide && [...params.keys()].length === 0
}

export function ChatsPage() {
  const [params] = useSearchParams()
  const { device, wide } = useDeviceClass()
  if (!showsChatList(wide, params)) return <AllChats />
  // A tablet's list sits in the content column, as the other pages do.
  return device === 'phone' ? <ChatsPanel variant="page" /> : <PageBody className="px-0 md:px-4"><ChatsPanel variant="page" /></PageBody>
}

function AllChats() {
  const { wide, device } = useDeviceClass()
  const navigate = useNavigate()
  const back = useBackLink((address) => address === '/chats')
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  // The shared project chip (projectStore): a project, Uncategorized (no project) or All.
  const scope = useScope()
  // An old link with ?project=<id> (from before the shared chip): it chooses that project once.
  const legacyProject = params.get('project')
  useEffect(() => {
    if (!legacyProject) return
    useProjectStore.getState().setProjectId(legacyProject)
    const next = new URLSearchParams(params)
    next.delete('project')
    setParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per such link
  }, [legacyProject])
  const tag = params.get('tag') ?? ''
  const show = params.get('show') ?? ''
  const age = params.get('age') ?? ''
  const sort = (params.get('sort') ?? 'recent') as NonNullable<ChatFilters['sort']>
  const [search, setSearch] = useState(q)
  const [pages, setPages] = useState(1)
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    // Apply pending text with a filter click, before the debounce can overwrite it.
    if (search.trim()) next.set('q', search.trim())
    else next.delete('q')
    if (value) next.set(key, value)
    else next.delete(key)
    if (!next.size && !wide) next.set('all', '1')
    setParams(next, { replace: true })
    setPages(1)
    setSelected(new Set())
  }
  // Search as you type, a moment after the last key.
  useEffect(() => {
    if (search.trim() === q) return
    const t = window.setTimeout(() => setParam('q', search.trim()), 250)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- other filter changes commit the text immediately
  }, [search, q])
  const filtering = Boolean(search || tag || age || show)
  const clearFilters = () => {
    const next = new URLSearchParams(params)
    for (const key of ['q', 'tag', 'age', 'show']) next.delete(key)
    if (!wide) next.set('all', '1')
    setSearch('')
    setParams(next, { replace: true })
    setPages(1)
    setSelected(new Set())
  }

  const projects = useProjects()
  const tags = useChatTags()
  // Worked out once per choice, so the list is not asked for again on every render.
  const range = useMemo(() => ageRange(age), [age])
  const projectMap = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p])), [projects.data])
  const chats = useConversations(q, {
    projectId: scope.kind === 'project' ? scope.project.id : null,
    noProject: scope.kind === 'uncategorized',
    tag,
    favorite: show === 'favorites',
    archived: show === 'archived',
    sort,
    activeAfter: range.after,
    activeBefore: range.before,
    limit: PAGE * pages + 1, // one extra tells whether there are more
  })
  const updating = chats.isPlaceholderData || search.trim() !== q
  const all = chats.data ?? []
  const shown = all.slice(0, PAGE * pages)
  const hasMore = all.length > shown.length

  const bulk = useBulkChats()
  // A phone: one row of chips that fits (the project, the order, active or archived); the tag and
  // the time are chosen from the ⋯ and show as chips only while set.
  const phone = device === 'phone'
  const tagOptions = [{ value: '', label: t('All tags') }, ...(tags.data ?? []).map((tg) => ({ value: tg.tag, label: `#${tg.tag} (${tg.count})` }))]
  const ageOptions = translated(AGES)
  const choose = async (title: string, key: 'tag' | 'age', options: { value: string; label: string }[]) => {
    const chosen = await chooseDialog({ title, options: options.map((o) => ({ value: o.value || ' none', label: o.label })) })
    if (chosen !== null) setParam(key, chosen === ' none' ? '' : chosen)
  }
  const menu: MenuAction[] = phone
    ? [
        ...((tags.data?.length ?? 0) > 0
          ? [{ label: tag ? t('Tag: {tag}', { tag: `#${tag}` }) : t('Filter by tag'), icon: <Tags />, onSelect: () => void choose(t('Tag'), 'tag', tagOptions) }]
          : []),
        { label: age ? t('Last active: {when}', { when: ageOptions.find((o) => o.value === age)?.label ?? age }) : t('Filter by last active'), icon: <Clock />, onSelect: () => void choose(t('Last active'), 'age', ageOptions) },
      ]
    : []
  const askMove = useMoveChats((s) => s.ask)
  // The two buttons that can be undone do the opposite when every selected chat is
  // already a favorite (or archived): "Favorite" becomes "Unfavorite", and so on.
  const picked = updating ? [] : shown.filter((c) => selected.has(c.id))
  const ids = picked.map((c) => c.id)
  const allFavorites = picked.length > 0 && picked.every((c) => c.pinned)
  const allArchived = picked.length > 0 ? picked.every((c) => c.archived) : show === 'archived'
  const allSelected = !updating && shown.length > 0 && picked.length === shown.length
  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const run = (action: BulkAction, extra: { tag?: string } = {}) =>
    // The selection stays, so several things can be done to the same chats
    // (chats that leave the list, e.g. when archived, drop out of it by themselves).
    bulk.mutate({ ids, action, ...extra })
  const addTag = async () => {
    const name = await promptDialog({ title: plural(ids.length, 'Tag {n} chat', 'Tag {n} chats'), label: t('Tag'), placeholder: t('e.g. ideas'), confirmLabel: t('Add tag') })
    if (name) run('add_tag', { tag: name })
  }
  const deleteSelected = async () => {
    const ok = await confirmDialog({
      title: plural(ids.length, 'Delete {n} chat?', 'Delete {n} chats?'),
      message: t('The chats and their attachments are deleted. This cannot be undone.'),
      confirmLabel: t('Delete'), danger: true,
    })
    if (ok) bulk.mutate({ ids, action: 'delete' }, { onSuccess: () => setSelected(new Set()) })
  }

  return (
    <PageBody>
      {/* The filters are the page's chips: on a phone one row that fits (the tag and the time
          are in the ⋯ there, chips only while set). The search is under them. */}
      <PageHeader title={t('All chats')}
        before={!wide && (
          <Link to="/chats" replace onClick={back} aria-label={t('Back')} title={t('Chats')}
            className="-ml-2 flex size-11 items-center justify-center rounded-control text-muted press-row hover:text-text">
            <ChevronLeft className="size-5" />
          </Link>
        )}
        count={chats.isSuccess && !updating ? plural(shown.length, '{count} chat', '{count} chats', { count: `${shown.length}${hasMore ? '+' : ''}` }) : undefined}
        primary={
          <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => void navigate('/')}>
            <span className="max-md:sr-only">{t('New chat')}</span>
          </Button>
        }
        chipsClassName="mb-3 flex flex-wrap items-center gap-1.5 max-sm:py-1 max-[350px]:[&>button]:px-1.5"
        menu={menu.length ? menu : undefined}
        chips={
          <>
            <Select variant="pill" aria-label={t('Sort by')} value={sort} onValueChange={(v) => setParam('sort', v === 'recent' ? '' : v)} options={translated(SORTS)} />
            {(tags.data?.length ?? 0) > 0 && (!phone || tag) && (
              <Select variant="pill" aria-label={t('Tag')} value={tag} onValueChange={(v) => setParam('tag', v)} options={tagOptions} />
            )}
            <Select variant="pill" aria-label={t('Show')} value={show} onValueChange={(v) => setParam('show', v)} options={translated(SHOW)} />
            {(!phone || age) && (
              <Select variant="pill" aria-label={t('Last active')} value={age} onValueChange={(v) => setParam('age', v)} options={ageOptions} />
            )}
          </>
        } />
      <FilterField className="mb-3" label={t('Search chats')} role="textbox"
        value={search} onChange={setSearch} placeholder={t('Search in titles and messages')} />

      {(chats.error ?? bulk.error) && <p className="mb-2 text-sm text-error">{errorMessage(chats.error ?? bulk.error)}</p>}

      {shown.length > 0 && (
        <div className={cn('flex min-h-11 flex-wrap items-center gap-2 rounded-t-card border border-b-0 border-border bg-card px-2 py-1.5 md:px-3',
          ids.length > 0 && 'sticky top-0 z-10 shadow-soft')}>
          <label className="flex min-w-0 items-center gap-2 whitespace-nowrap text-sm text-muted">
            <Checkbox checked={allSelected} disabled={updating} aria-label={t('Select all shown')}
              onChange={() => setSelected(allSelected ? new Set() : new Set(shown.map((c) => c.id)))} />
            {ids.length === 0 && <span className="truncate">{t('Select all shown')}</span>}
          </label>
          {ids.length > 0 && (
            // The count doubles as the way to let go of the selection.
            <button type="button" aria-label={t('Clear selection')} title={t('Clear selection')} onClick={() => setSelected(new Set())}
              className="-ml-0.5 flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent-soft pl-2.5 pr-1.5 text-sm font-medium text-text hover:bg-accent-soft/70 pointer-coarse:h-8">
              {rich('{n}<s> selected</s>', { s: (c) => <span className="min-[380px]:max-md:hidden">{c}</span> }, { n: ids.length })} <X className="h-3.5 w-3.5" />
            </button>
          )}
          {ids.length === 0 && filtering && (
            <button type="button" className="ml-auto rounded-control px-2 py-1.5 text-sm font-medium text-text press-row" onClick={clearFilters}>
              {t('Clear filters')}
            </button>
          )}
          {ids.length > 0 && <div className="ml-auto flex max-w-full flex-wrap items-center gap-1 max-[380px]:w-full max-[380px]:justify-between md:gap-1.5" role="toolbar" aria-label={t('Actions for the selected chats')}>
            {allArchived
              ? <BulkButton label={t('Unarchive')} icon={<ArchiveRestore />} disabled={bulk.isPending} onClick={() => run('unarchive')} />
              : <BulkButton label={t('Archive')} icon={<Archive />} disabled={bulk.isPending} onClick={() => run('archive')} />}
            {allFavorites
              ? <BulkButton label={t('Unfavorite')} icon={<StarOff />} disabled={bulk.isPending} onClick={() => run('unfavorite')} />
              : <BulkButton label={t('Favorite')} icon={<Star />} disabled={bulk.isPending} onClick={() => run('favorite')} />}
            <BulkButton label={t('Tag')} icon={<Tags />} disabled={bulk.isPending} onClick={() => void addTag()} />
            <BulkButton label={t('Move')} icon={<FolderInput />} disabled={bulk.isPending} onClick={() => askMove(ids)} />
            <BulkButton label={t('Delete')} icon={<Trash2 />} disabled={bulk.isPending} onClick={() => void deleteSelected()} />
          </div>}
        </div>
      )}

      {chats.isSuccess && shown.length === 0 ? (
        <EmptyState icon={<MessagesSquare className="h-5 w-5" />} title={t('No chats here')}
          action={filtering
            ? <Button variant="secondary" onClick={clearFilters}>{t('Clear filters')}</Button>
            : <Button variant="secondary" onClick={() => void navigate('/')}>{t('Start a new chat')}</Button>}
          description={filtering ? t('Nothing matches these filters.') : undefined} />
      ) : (
        <div aria-busy={updating} inert={updating} className={cn('overflow-hidden rounded-b-card border border-border bg-card shadow-soft transition-opacity', updating && 'opacity-60')}>
          {shown.map((conv) => (
            <Row key={conv.id} conv={conv} project={conv.project_id ? projectMap.get(conv.project_id) : undefined}
              selected={selected.has(conv.id)} onToggle={() => toggle(conv.id)} />
          ))}
        </div>
      )}
      {hasMore && !updating && (
        <div className="mt-3 flex justify-center">
          <Button variant="secondary" loading={chats.isFetching} onClick={() => setPages(pages + 1)}>{t('Show more')}</Button>
        </div>
      )}
    </PageBody>
  )
}
