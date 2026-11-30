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
import { Archive, ArchiveRestore, Clock, FolderInput, MessagesSquare, Plus, Star, StarOff, Tags, Trash2, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { ActionMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { chooseDialog, confirmDialog, promptDialog } from '@/components/ui/dialogs'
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
/** A filter as a small pill that is only as wide as its text, so four fit on a phone. */
/** One action for the selected chats: an outlined button; on a phone just its icon. */
function BulkButton({ label, icon, disabled, onClick }: { label: string; icon: ReactNode; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="relative flex h-8 items-center justify-center gap-1.5 rounded-control border border-border text-sm touch-target font-medium text-muted press-row hover:text-text disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted max-sm:w-9 sm:px-2.5 pointer-coarse:h-9 [&>svg]:h-3.5 [&>svg]:w-3.5">
      {icon}
      <span className="max-sm:hidden">{label}</span>
    </button>
  )
}

function Row({ conv, project, selected, onToggle }: { conv: Conversation; project?: Project; selected: boolean; onToggle: () => void }) {
  const actions = useChatActions(conv)
  return (
    <div className={cn('flex items-center gap-2 border-b border-border px-2 py-1.5 last:border-0 md:px-3', selected && 'bg-accent-soft/50')}>
      <Checkbox checked={selected} onChange={onToggle} aria-label={t('Select {title}', { title: conv.title })} />
      <Link to={`/c/${conv.id}`} className="min-w-0 flex-1 rounded-control px-1 py-1 press-row">
        <span className="flex items-center gap-1.5">
          {conv.pinned && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-warning" aria-label={t('Favorite')} />}
          <span className="truncate text-base font-medium">{conv.title}</span>
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
          <span>{formatWhen(conv.last_message_at)}</span>
          {project && (
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: project.color }} /> {project.name}
            </span>
          )}
          {conv.tags.map((tag) => <span key={tag}>#{tag}</span>)}
          {conv.archived && <Badge>{t('Archived')}</Badge>}
        </span>
        {conv.snippet && <span className="mt-0.5 block truncate text-xs text-subtle">{conv.snippet}</span>}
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
  const navigate = useNavigate()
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
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
    setPages(1)
    setSelected(new Set())
  }
  // Search as you type, a moment after the last key.
  useEffect(() => {
    if (search.trim() === q) return
    const t = window.setTimeout(() => setParam('q', search.trim()), 250)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the text changes
  }, [search])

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
  const all = chats.data ?? []
  const shown = all.slice(0, PAGE * pages)
  const hasMore = all.length > shown.length

  const bulk = useBulkChats()
  // A phone: one row of chips that fits (the project, the order, active or archived); the tag and
  // the time are chosen from the ⋯ and show as chips only while set.
  const phone = useDeviceClass().device === 'phone'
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
  const ids = [...selected].filter((id) => shown.some((c) => c.id === id))
  // The two buttons that can be undone do the opposite when every selected chat is
  // already a favorite (or archived): "Favorite" becomes "Unfavorite", and so on.
  const picked = shown.filter((c) => selected.has(c.id))
  const allFavorites = picked.length > 0 && picked.every((c) => c.pinned)
  const allArchived = picked.length > 0 ? picked.every((c) => c.archived) : show === 'archived'
  const allSelected = shown.length > 0 && picked.length === shown.length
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
        count={chats.isSuccess ? plural(shown.length, '{count} chat', '{count} chats', { count: `${shown.length}${hasMore ? '+' : ''}` }) : undefined}
        primary={
          <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => void navigate('/')}>
            <span className="max-md:sr-only">{t('New chat')}</span>
          </Button>
        }
        chipsClassName="no-scrollbar -mx-4 mb-3 flex items-center gap-1.5 overflow-x-auto px-4 max-sm:py-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 [&>*]:shrink-0"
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
      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search in titles and messages')} aria-label={t('Search chats')}
        className="mb-3 h-10 w-full rounded-control border border-border bg-surface px-3 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft" />

      {(chats.error ?? bulk.error) && <p className="mb-2 text-sm text-error">{errorMessage(chats.error ?? bulk.error)}</p>}

      {/* Select all, and what to do with the selection. From `sm` up the actions are always
          there (greyed out until something is selected), so the bar never changes size; a phone
          shows them only once something is selected (they filled the row for nothing). */}
      <div className="mb-2 flex h-12 items-center gap-2 rounded-card border border-border bg-card px-2 shadow-soft md:px-3 pointer-coarse:h-14">
        <label className="flex min-w-0 items-center gap-2 whitespace-nowrap text-sm text-muted">
          <Checkbox checked={allSelected} disabled={shown.length === 0} aria-label={t('Select all shown')}
            onChange={() => setSelected(allSelected ? new Set() : new Set(shown.map((c) => c.id)))} />
          {ids.length === 0 && <span className="text-trim truncate py-[0.3em]">{plural(shown.length, '{count} chat', '{count} chats', { count: `${shown.length}${hasMore ? '+' : ''}` })}</span>}
        </label>
        {ids.length > 0 && (
          // The count doubles as the way to let go of the selection.
          <button type="button" aria-label={t('Clear selection')} title={t('Clear selection')} onClick={() => setSelected(new Set())}
            className="-ml-0.5 flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent-soft pl-2.5 pr-1.5 text-sm font-medium text-accent hover:bg-accent-soft/70 pointer-coarse:h-8">
            {rich('{n}<s> selected</s>', { s: (c) => <span className="max-sm:hidden">{c}</span> }, { n: ids.length })} <X className="h-3.5 w-3.5" />
          </button>
        )}
        <div className={cn('ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5', ids.length === 0 && 'max-sm:hidden')} role="toolbar" aria-label={t('Actions for the selected chats')}>
          {allArchived
            ? <BulkButton label={t('Unarchive')} icon={<ArchiveRestore />} disabled={!ids.length} onClick={() => run('unarchive')} />
            : <BulkButton label={t('Archive')} icon={<Archive />} disabled={!ids.length} onClick={() => run('archive')} />}
          {allFavorites
            ? <BulkButton label={t('Unfavorite')} icon={<StarOff />} disabled={!ids.length} onClick={() => run('unfavorite')} />
            : <BulkButton label={t('Favorite')} icon={<Star />} disabled={!ids.length} onClick={() => run('favorite')} />}
          <BulkButton label={t('Tag')} icon={<Tags />} disabled={!ids.length} onClick={() => void addTag()} />
          <BulkButton label={t('Move')} icon={<FolderInput />} disabled={!ids.length} onClick={() => askMove(ids)} />
          <BulkButton label={t('Delete')} icon={<Trash2 />} disabled={!ids.length} onClick={() => void deleteSelected()} />
        </div>
      </div>

      {chats.isSuccess && shown.length === 0 ? (
        <EmptyState icon={<MessagesSquare className="h-5 w-5" />} title={t('No chats here')}
          description={q || scope.kind !== 'all' || tag || show || age ? t('Nothing matches these filters.') : t('Start one with “New chat”.')} />
      ) : (
        <div className="overflow-hidden rounded-card border border-border bg-card shadow-soft">
          {shown.map((conv) => (
            <Row key={conv.id} conv={conv} project={conv.project_id ? projectMap.get(conv.project_id) : undefined}
              selected={selected.has(conv.id)} onToggle={() => toggle(conv.id)} />
          ))}
        </div>
      )}
      {hasMore && (
        <div className="mt-3 flex justify-center">
          <Button variant="secondary" loading={chats.isFetching} onClick={() => setPages(pages + 1)}>{t('Show more')}</Button>
        </div>
      )}
    </PageBody>
  )
}
