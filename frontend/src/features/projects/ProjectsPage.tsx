/**
 * Projects: each one is a workspace of its own for chats, tasks, calendar events,
 * documents and files. Choosing one in the sidebar's switcher narrows every screen to
 * it; "All projects" shows everything together.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { Archive, ArchiveRestore, ArrowUpRight, ChevronDown, FolderKanban, Link2, Pencil, Plus, SquarePen, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { PAGE_INFO, useOffPages } from '@/features/settings/navigation'
import { useProjectStore, useScopeChoice } from '@/app/projectStore'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Dialog } from '@/components/ui/Dialog'
import { confirmDialog } from '@/components/ui/dialogs'
import { EmptyState } from '@/components/ui/EmptyState'
import { FilterField } from '@/components/ui/FilterField'
import { Field, Input, Textarea } from '@/components/ui/Input'
import { Lingering } from '@/components/ui/Lingering'
import { Select } from '@/components/ui/Select'
import { useProfiles } from '@/features/profiles/api'
import { useModels } from '@/features/providers/api'
import { useShareDialog } from '@/features/shares/shareStore'
import { type Project, useDeleteProject, useProjects, useSaveProject } from '@/features/tasks/api'
import { PageBody } from '@/components/ui/PageBody'
import { PageHeader } from '@/components/ui/PageHeader'
import { cn } from '@/lib/cn'
import { plural, t } from '@/lib/i18n'

const COLORS = ['#6b7280', '#ef4444', '#f59e0b', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899']

function ProjectDialog({ project, nextColor, onClose }: { project: Project | null; nextColor: string; onClose: () => void }) {
  const save = useSaveProject()
  const models = useModels()
  const profiles = useProfiles()
  const [name, setName] = useState(project?.name ?? '')
  const [color, setColor] = useState(project?.color ?? nextColor)
  const [instructions, setInstructions] = useState(project?.instructions ?? '')
  const [modelId, setModelId] = useState(project?.default_model_id ?? '')
  const [profileId, setProfileId] = useState(project?.default_profile_id ?? '')
  const chatModels = (models.data ?? []).filter((m) => m.enabled && m.provider_enabled && m.capabilities.chat !== false)

  const submit = () =>
    save.mutate(
      {
        id: project?.id, name: name.trim(), color, archived: project?.archived ?? false, instructions,
        default_model_id: modelId || null, default_profile_id: profileId || null,
      },
      { onSuccess: onClose },
    )

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={project ? t('Edit project') : t('New project')}
      description={project
        ? t('Files are in {files}/ and documents in {documents}/. Renaming keeps these folders.', { files: project.files_path, documents: project.documents_path })
        : t('A project gets its own folder for files and one for documents.')}
      className="md:w-[min(92vw,520px)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={submit}>
            {project ? t('Save') : t('Create project')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t('Name')}>
          <Input value={name} maxLength={100} autoFocus={!project} placeholder={t('e.g. Thesis')} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && name.trim() && submit()} />
        </Field>
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('Colour')}>
          {COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)}
              style={{ backgroundColor: c }}
              className={`h-6 w-6 rounded-full pointer-coarse:h-8 pointer-coarse:w-8 ${color === c ? 'ring-2 ring-accent ring-offset-2 ring-offset-card' : ''}`} />
          ))}
        </div>
        <Field label={t('Instructions for the assistant')} hint={t('Added to every chat in this project, in Chat and Agent mode.')}>
          <Textarea rows={4} value={instructions} maxLength={20000} placeholder={t('e.g. This is my thesis on river ecology. Write British English and cite sources.')}
            onChange={(e) => setInstructions(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Default model')} hint={t('For new chats here.')}>
            <Select value={modelId} onValueChange={setModelId}
              options={[{ value: '', label: t('Same as everywhere') }, ...chatModels.map((m) => ({ value: m.id, label: m.display_name }))]} />
          </Field>
          <Field label={t('Default agent profile')} hint={t('For Agent mode here.')}>
            <Select value={profileId} onValueChange={setProfileId}
              options={[{ value: '', label: t('Default agent') }, ...(profiles.data ?? []).map((p) => ({ value: p.id, label: p.name }))]} />
          </Field>
        </div>
      </div>
      {save.isError && <p className="mt-3 text-sm text-error">{errorMessage(save.error)}</p>}
    </Dialog>
  )
}

const destinations = ['chats', 'tasks', 'calendar', 'documents', 'files'] as const

function ProjectCard({ project, onEdit }: { project: Project; onEdit: () => void }) {
  const navigate = useNavigate()
  const save = useSaveProject()
  const remove = useDeleteProject()
  // Working in a project: new chats go into it (the Chats page's choice).
  const { projectId } = useScopeChoice('chats')
  const setProjectId = useProjectStore((s) => s.setProjectId)
  const askShare = useShareDialog((s) => s.ask)
  const current = projectId === project.id

  const confirmDelete = async () => {
    const ok = await confirmDialog({
      title: t('Delete “{name}”?', { name: project.name }),
      message: t('Its chats, tasks and events are kept, without a project. The folders {files}/ and {documents}/ stay where they are.', { files: project.files_path, documents: project.documents_path }),
      confirmLabel: t('Delete project'),
      danger: true,
    })
    // mutateAsync: this card is gone before the answer arrives.
    if (ok) void remove.mutateAsync(project.id).then(() => current && setProjectId(null, 'chats'), () => undefined)
  }
  const off = useOffPages()
  const open = (path: string) => {
    setProjectId(project.id)
    void navigate(path)
  }

  const links = destinations.filter((id) => !off.includes(id))
  const counts = {
    chats: [project.chats, plural(project.chats, 'chats', 'chats')],
    tasks: [project.open_tasks, plural(project.open_tasks, 'open tasks', 'open tasks')],
    calendar: [project.events, plural(project.events, 'events', 'events')],
    documents: [project.documents, plural(project.documents, 'documents', 'documents')],
    files: null,
  } as const
  return (
    <Card className={cn('flex min-w-0 flex-col', current && 'border-accent/60')}>
      <div className="flex items-center gap-2 px-4 py-3">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-xl"
          style={{ background: `color-mix(in srgb, ${project.color} 16%, var(--card))` }}>
          <FolderKanban className="size-5" style={{ color: `color-mix(in srgb, ${project.color} 75%, var(--text))` }} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold leading-snug [overflow-wrap:anywhere]">
            {project.archived ? project.name : (
              <button type="button" onClick={() => open('/home')} title={t('Open project on Home')}
                className="relative text-left hover:text-accent touch-target">
                {project.name} <ArrowUpRight aria-hidden className="inline size-3.5 text-muted" />
              </button>
            )}
          </h3>
          {current && <Badge tone="accent">{t('Working in this')}</Badge>}
        </div>
        {!project.archived && !off.includes('chats') && (
          <Button size="sm" variant="ghost" icon={<SquarePen className="size-4" />} title={t('New chat')} onClick={() => open('/')}>
            <span className="max-sm:sr-only">{t('New chat')}</span>
          </Button>
        )}
        <ActionMenu
          label={t('Actions for {name}', { name: project.name })}
          actions={[
            { label: t('Edit'), icon: <Pencil />, onSelect: onEdit },
            { label: t('Share'), icon: <Link2 />, onSelect: () => askShare({ kind: 'project', id: project.id, title: project.name }) },
            project.archived
              ? { label: t('Use again'), icon: <ArchiveRestore />, onSelect: () => save.mutate({ ...project, archived: false }) }
              : { label: t('Archive'), icon: <Archive />, onSelect: () => save.mutate({ ...project, archived: true }, { onSuccess: () => current && setProjectId(null, 'chats') }) },
            { label: t('Delete'), icon: <Trash2 />, danger: true, onSelect: () => void confirmDelete() },
          ]}
        />
      </div>
      {project.instructions && <p className="mb-3 line-clamp-2 break-words px-4 text-sm text-muted">{project.instructions}</p>}
      {(save.error ?? remove.error) && <p role="alert" className="px-4 pb-3 text-sm text-error">{errorMessage(save.error ?? remove.error)}</p>}
      {project.archived && (
        <div className="flex flex-wrap gap-x-3 px-4 pb-3 text-sm text-muted">
          {links.map((id) => {
            const count = counts[id]
            return count && <span key={id}>{count[0]} {count[1]}</span>
          })}
        </div>
      )}
      {!project.archived && links.length > 0 && (
        <div role="group" aria-label={project.name} className="mt-auto grid auto-cols-fr grid-flow-col border-t border-border p-1.5">
          {links.map((id) => {
            const { icon: Icon, label, short, to } = PAGE_INFO[id]
            const count = counts[id]
            const detail = count ? `${count[0]} ${count[1]}` : undefined
            return (
              <button type="button" key={id} onClick={() => open(to)} aria-label={t(label)} aria-description={detail} title={detail}
                className="press-row flex min-w-0 flex-col items-center gap-1 rounded-control py-2 text-xs font-medium text-muted hover:text-text">
                <span className="flex items-center gap-1 text-sm font-semibold tabular-nums text-text">
                  <Icon aria-hidden className="size-4 text-accent" />{count && count[0] > 0 && count[0]}
                </span>
                <span className="max-w-full [overflow-wrap:anywhere]">{t(short ?? label)}</span>
              </button>
            )
          })}
        </div>
      )}
    </Card>
  )
}

export function ProjectsPage() {
  const projects = useProjects()
  const [editing, setEditing] = useState<{ project: Project | null } | null>(null)
  const all = projects.data ?? []
  const [filter, setFilter] = useState('')
  const current = useScopeChoice().projectId
  const query = filter.trim().toLocaleLowerCase()
  const matches = all.filter((p) => p.name.toLocaleLowerCase().includes(query))
  const active = matches.filter((p) => !p.archived).sort((a, b) => Number(b.id === current) - Number(a.id === current))
  const archived = matches.filter((p) => p.archived)
  const cards = (items: Project[]) => (
    <div className={cn('grid gap-3 md:gap-4', items.length > 1 && 'lg:grid-cols-2')}>
      {items.map((p) => <ProjectCard key={p.id} project={p} onEdit={() => setEditing({ project: p })} />)}
    </div>
  )
  return (
    <PageBody width="wide">
      <PageHeader title={t('Projects')}
        primary={all.length > 0 && (
          <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing({ project: null })}>
            <span className="max-md:sr-only">{t('New project')}</span>
          </Button>
        )} />
      {(all.length > 1 || filter) && (
        <FilterField className="mb-4 lg:max-w-sm" label={t('Find a project')} value={filter} onChange={setFilter} />
      )}
      {projects.error && <p className="mb-2 text-sm text-error">{errorMessage(projects.error)}</p>}
      {projects.isSuccess && all.length === 0 ? (
        <EmptyState compact icon={<FolderKanban className="size-6" />} title={t('No projects yet')}
          action={<Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing({ project: null })}>{t('New project')}</Button>}
          description={t('Create one to keep the chats, tasks, events, documents and files of one piece of work together.')} />
      ) : (
        <>
          {projects.isSuccess && !matches.length && <p role="status" className="py-6 text-center text-muted">{t('No matching projects')}</p>}
          {active.length > 0 && cards(active)}
          {archived.length > 0 && (
            <details key={query ? 'filtered' : 'all'} open={!!query || !active.length} className="group mt-4">
              <summary className="mb-2 flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-text">
                <Archive className="size-4" aria-hidden />{t('Archived')} <span className="text-muted">{archived.length}</span>
                <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
              </summary>
              {cards(archived)}
            </details>
          )}
        </>
      )}
      <Lingering value={editing}>
        {(shown) => (
          <ProjectDialog project={shown.project} nextColor={COLORS[all.length % COLORS.length]} onClose={() => setEditing(null)} />
        )}
      </Lingering>
    </PageBody>
  )
}
