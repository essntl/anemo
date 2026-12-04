/**
 * Documents: a list on the left, the open document on the right. Below 1024px (phones
 * and a tablet upright, spec 28 §4) the list and the editor are separate screens
 * (/documents and /documents/:id): the list fills the page until a document is opened.
 *
 * A document can also be addressed by its file, /documents/<folder>/<name>.md (as an
 * answer may write it): that opens the document, keeping any #… that points at a part
 * of it.
 */
import { type CSSProperties, lazy, Suspense, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { useScope } from '@/app/projectStore'
import { useZenMode } from '@/app/sidebarStore'
import { useProjects } from '@/features/tasks/api'
import { FileText } from 'lucide-react'
import { api, unwrap } from '@/api/client'
import { EmptyState } from '@/components/ui/EmptyState'
import { ResizeHandle } from '@/components/ui/ResizeHandle'
import { useResizableWidth } from '@/hooks/useResizableWidth'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { useDocuments } from './api'
import { OUTSIDE, useListView } from './docListStore'
import { documentPathFromAddress } from './passage'
import { DocumentEditor } from './components/DocumentEditor'
import { DocumentList } from './components/DocumentList'
import { BrokenLinks } from '@/features/links/BrokenLinks'
import { SuggestionsReview } from '@/features/properties/SuggestionsReview'
import { TagSuggestionsReview } from '@/features/properties/TagSuggestionsReview'

const DocumentTableView = lazy(() =>
  import('./components/DocumentTableView').then((m) => ({ default: m.DocumentTableView })),
)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function DocumentByPath({ address }: { address: string }) {
  const navigate = useNavigate()
  const { hash } = useLocation()
  const path = documentPathFromAddress(address)
  const found = useQuery({
    queryKey: ['document-by-path', path],
    queryFn: async () => unwrap(await api.GET('/api/documents/by-path', { params: { query: { path } } })),
    retry: false,
  })
  const id = found.data?.id
  useEffect(() => {
    if (id) navigate(`/documents/${id}${hash}`, { replace: true })
  }, [id, hash, navigate])

  if (!found.isError) return null
  return (
    <div className="p-8 text-sm">
      <p className="text-error">{t('There is no document {path}.', { path })}</p>
      <Link to="/documents" className="mt-2 inline-block text-accent underline">{t('All documents')}</Link>
    </div>
  )
}

/** Browser storage: "0" while the document list beside an open document is put away. */
const LIST = 'anemo.docList'
/** Browser storage: the list's width (dragged at its edge), from `lg` up. */
const WIDTH = 'anemo.docList.width'

export function DocumentsPage() {
  const params = useParams()
  // /documents/<id>, or /documents/<path> (the "*" route).
  const address = params.documentId ?? params['*'] ?? undefined
  const documentId = address && UUID.test(address) ? address : undefined
  const documents = useDocuments()
  const open = documents.data?.documents.find((d) => d.id === documentId)
  // A project's documents live in the folder documents/<its folder name>/.
  const scope = useScope()
  const project = scope.kind === 'project' ? scope.project : null
  const place = project?.id ?? OUTSIDE
  const view = useListView(place)
  const zen = useZenMode((s) => s.active)
  // Uncategorized: the documents in no project's folder (an archived project's are filed too).
  const projects = useProjects()
  const outside = scope.kind === 'uncategorized' ? (projects.data ?? []).map((p) => p.slug) : undefined

  // The list beside an open document: shown unless it was put away, remembered on this device.
  const [listOpen, setListOpen] = useState(() => { try { return localStorage.getItem(LIST) !== '0' } catch { return true } })
  const toggleList = () => {
    try { localStorage.setItem(LIST, listOpen ? '0' : '1') } catch { /* no storage: just not remembered */ }
    setListOpen(!listOpen)
  }
  const width = useResizableWidth(WIDTH, { initial: 240, min: 200, max: 480 })
  const showTable = !address && view.displayMode === 'table'

  if (zen && documentId) {
    return (
      <div className="flex h-full w-full bg-surface">
        <section className="min-w-0 flex-1">
          <DocumentEditor key={documentId} id={documentId} list={{ hidden: !listOpen, toggle: toggleList }} />
        </section>
      </div>
    )
  }

  return (
    // From `md` up the page is one panel on the ground; from `lg` the list and the editor share it.
    <div className="flex h-full md:mx-3 md:mb-3 md:h-[calc(100%-0.75rem)] md:overflow-hidden md:rounded-panel md:border md:border-border md:bg-surface md:shadow-soft">
      {showTable ? (
        <section className="min-w-0 flex-1">
          <Suspense fallback={null}>
            <DocumentTableView projectFolder={project?.slug} outside={outside} />
          </Suspense>
        </section>
      ) : (
        <>
          {/* Beside an open document the list can be put away (the button in the editor's header). */}
          <aside style={{ '--doc-list-w': `${width.width}px` } as CSSProperties}
            className={cn('relative w-full shrink-0 lg:w-(--doc-list-w) lg:border-r lg:border-border', address && 'hidden', address && listOpen && 'lg:block')}>
            <ResizeHandle size={width} label={t('Width of the document list')} className="hidden lg:block" />
            <SuggestionsReview />
            <TagSuggestionsReview />
            <BrokenLinks />
            <DocumentList currentFolder={open?.folder ?? project?.slug ?? ''} projectFolder={project?.slug} outside={outside} />
          </aside>
          <section className={cn('min-w-0 flex-1', !address && 'hidden lg:block')}>
            {documentId ? (
              // The key gives every document its own fresh editor state.
              <DocumentEditor key={documentId} id={documentId} list={{ hidden: !listOpen, toggle: toggleList }} />
            ) : address ? (
              <DocumentByPath key={address} address={address} />
            ) : (
              <EmptyState icon={<FileText className="h-5 w-5" />} title={t('Choose a document')}
                description={t('Or create one. Documents are plain Markdown files in your workspace, so agents and other tools can work with them too.')} />
            )}
          </section>
        </>
      )}
    </div>
  )
}
