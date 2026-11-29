import { Link, useNavigate } from 'react-router'
import { FileText, Plus } from 'lucide-react'
import { useMemo } from 'react'
import { useScope } from '@/app/projectStore'
import { useProjects } from '@/features/tasks/api'
import { useCreateDocument } from '@/features/documents/api'
import { t } from '@/lib/i18n'
import { useRecentDocuments } from '../api'
import { useEmptyNote } from '../emptyWidget'
import type { WidgetLayout } from '../layout'
import { ROWS } from './rows'
import { WidgetHeader } from './parts'

/** Recent documents: the last edited ones with their first line; + starts a new one. */
export function DocumentsWidget({ item }: { item: WidgetLayout }) {
  const navigate = useNavigate()
  const scope = useScope()
  const project = scope.kind === 'project' ? scope.project : null
  const projects = useProjects()
  const rows = ROWS[item.h] + (item.w > 1 ? 2 : 0)
  // Uncategorized: the server can't leave the projects' folders out, so more are asked
  // for and those in a project's folder are dropped here.
  const unfiled = scope.kind === 'uncategorized'
  const docs = useRecentDocuments(unfiled ? rows + 30 : rows, project?.slug)
  const shown = useMemo(() => {
    const all = docs.data ?? []
    if (!unfiled) return all
    const folders = (projects.data ?? []).map((p) => p.slug)
    return all.filter((d) => !folders.some((f) => d.folder === f || d.folder.startsWith(`${f}/`))).slice(0, rows)
  }, [docs.data, projects.data, unfiled, rows])
  const create = useCreateDocument()
  const empty = docs.isSuccess && shown.length === 0
  // A phone folds it to one line while there is nothing.
  useEmptyNote(empty ? t('No documents yet.') : null)
  return (
    <>
      <WidgetHeader title={t('Recent documents')} icon={<FileText />} to="/documents">
        <button type="button" aria-label={t('New document')} title={t('New document')} disabled={create.isPending}
          onClick={() => create.mutate({ title: t('Untitled'), folder: project?.slug ?? '' }, { onSuccess: (doc) => void navigate(`/documents/${doc.id}`) })}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target">
          <Plus className="h-4 w-4" />
        </button>
      </WidgetHeader>
      <div className="flex-1 px-2 pb-3">
        {empty && <p className="px-2 py-2 text-sm text-muted">{t('No documents yet.')}</p>}
        <ul>
          {shown.map((d) => (
            <li key={d.id}>
              <Link to={`/documents/${d.id}`} className="block rounded-control px-2 py-1.5 hover:bg-surface-hover">
                <span className="block truncate text-base font-medium">{d.title}</span>
                <span className="block truncate text-xs text-muted">{d.excerpt || t('Empty')}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
