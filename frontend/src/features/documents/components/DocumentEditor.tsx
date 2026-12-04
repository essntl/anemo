/**
 * One open document: the editor (rich text or Markdown source), autosave with its
 * status, and the document's actions. A sketch opens in its own view instead
 * (features/sketch/SketchDocument), in the same frame (DocumentShell).
 *
 * <DocumentEditor> loads the document; <EditorSession> holds the editing state
 * for one loaded version. When the file changes elsewhere while nothing is
 * unsaved here (an agent edited it, a revision was restored), the session is
 * simply restarted with the new text.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Link, useLocation, useNavigate } from 'react-router'
import { Code2, Download, FolderInput, History, Link2, ListPlus, Maximize2, MessageSquare, Minimize2, Pencil, Pin, PinOff, ShieldCheck, ShieldOff, Sparkles, Trash2, Type, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { useZenMode } from '@/app/sidebarStore'
import { ActionMenu } from '@/components/ui/ActionMenu'
import { Button } from '@/components/ui/Button'
import { toast } from '@/components/ui/toast'
import { downloadUrl } from '@/features/files/api'
import { CodeEditor } from '@/features/files/components/LazyCodeEditor'
import { useShareDialog } from '@/features/shares/shareStore'
import { shortcutText } from '@/features/shortcuts/registry'
import { SketchSession } from '@/features/sketch/SketchDocument'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { useShortcut } from '@/hooks/useShortcut'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { type DocumentContent, useDocument, useSetProperties } from '../api'
import { imagesToEditor, imagesToFile, joinFrontMatter, needsSourceMode, splitFrontMatter, tidyMarkdown } from '../markdown'
import { useShowPassage } from '../passage'
import { useOutline } from '../useOutline'
import { useAutosave } from '../useAutosave'
import { useAgentEdit } from '../agentEdit'
import { useDocumentActions } from '../useDocumentActions'
import { AgentEditNotice } from './AgentEditNotice'
import { DocumentChat } from './DocumentChat'
import { DocumentInfo } from './DocumentInfo'
import { DocumentHeader, type ListToggle, PanelButton, SaveBanners, SaveStatus, type SessionProps, SidePanel } from './DocumentShell'
import { useSidePanel } from '../useSidePanel'
import { RevisionsDialog } from './RevisionsDialog'
import { RichEditor } from './RichEditor'
import { Lingering } from '@/components/ui/Lingering'
import { DocumentBacklinks } from '@/features/links/DocumentBacklinks'
import { HubList } from './HubList'
import { NewTaskDialog } from '@/features/links/NewTaskDialog'
import { documentLink } from '@/lib/appLinks'
import { PropertiesBar, showsProperties } from './PropertiesBar'
import { useRecordRecent } from '@/app/recentStore'

function EditorSession({ doc, server, onServerChanged, onLoadOther, list }: SessionProps) {
  const navigate = useNavigate()
  const autosave = useAutosave(doc)
  const actions = useDocumentActions({ id: doc.id, server, save: autosave.flush, baseHash: autosave.baseHash })
  const setProps = useSetProperties(doc.id)
  const [historyOpen, setHistoryOpen] = useState(false)
  const zen = useZenMode((s) => s.active)
  const toggleZen = useZenMode((s) => s.toggle)
  const [sidekickOpen, setSidekickOpen] = useState(false)
  useShortcut('documents.zen', () => toggleZen())
  // The panel beside the text (outline, details, chat).
  const panel = useSidePanel()
  const desktop = useMediaQuery(DESKTOP)
  const { wide, shown: showInfo } = panel
  // An agent's edit to decide about: shown in the panel, and as a dot on its button while it is put away.
  const agentEdit = useAgentEdit(doc.id)
  const openHistory = () => {
    panel.closeSheet()
    setHistoryOpen(true)
  }
  const askShare = useShareDialog((s) => s.ask)
  const start = useMemo(() => splitFrontMatter(doc.content), [doc.content])
  // Documents the rich editor would damage (raw HTML, footnotes) open as Markdown source.
  const richIsLossy = useMemo(() => needsSourceMode(start.body), [start.body])
  const [mode, setMode] = useState<'rich' | 'source'>(richIsLossy ? 'source' : 'rich')
  const frontMatter = useRef(start.frontMatter)
  const busy = autosave.state !== 'saved'
  // A link to a part of the document (#heading, #text=…): scroll there and highlight it.
  const page = useRef<HTMLDivElement>(null)
  const { hash } = useLocation()
  useShowPassage(page, hash, () => toast({ message: t('The quoted passage isn’t in this document any more.') }))
  // The outline of what is being typed, the heading in view (rich editor) and the way to one.
  const outline = useOutline(page, autosave.text, !zen && showInfo && mode === 'rich')

  // The file changed on the server and we have nothing unsaved: show the new version.
  const { state: saveState, baseHash } = autosave
  useEffect(() => {
    if (saveState === 'saved' && server.hash !== baseHash()) onServerChanged()
    // Only when the server version or our save state changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.hash, saveState])

  const switchMode = (next: 'rich' | 'source') => {
    frontMatter.current = splitFrontMatter(autosave.text).frontMatter
    setMode(next)
  }
  const onRichChange = (markdown: string) =>
    autosave.setText(joinFrontMatter(frontMatter.current, imagesToFile(tidyMarkdown(markdown), server.path)))

  const askAi = () => navigate(`/?doc=${encodeURIComponent(server.path)}&title=${encodeURIComponent(server.title)}`)
  const project = actions.project
  const keepActive = Boolean(server.properties?.keep_active)
  const toggleKeepActive = async () => {
    if (!(await autosave.flush())) return
    setProps.mutate(
      { set: { keep_active: keepActive ? null : true }, baseHash: autosave.baseHash() },
      {
        onSuccess: () =>
          toast({ message: keepActive ? t('“{title}” can auto-archive again.', { title: server.title }) : t('“{title}” will stay active.', { title: server.title }) }),
        onError: (err) => toast({ message: errorMessage(err) }),
      },
    )
  }
  // "New task": a task with the document's properties and a link back.
  const [newTask, setNewTask] = useState(false)

  const heading = (
    <>
      <h2 className="min-w-0 flex-1 truncate text-lg font-semibold" title={server.path}>{server.title}</h2>
      <SaveStatus state={autosave.state} />
    </>
  )
  const docChat = <DocumentChat documentId={doc.id} title={server.title} path={server.path} projectId={project?.id ?? null} save={autosave.flush} />
  const info = (
    <DocumentInfo documentId={doc.id} path={server.path} words={outline.words} outline={outline.outline} active={outline.active}
      onJump={(index) => { outline.jump(index); panel.closeSheet() }} onHistory={openHistory} onClose={wide ? undefined : panel.closeSheet}
      notice={agentEdit && <AgentEditNotice edit={agentEdit} onReview={openHistory} />}
      chat={docChat} />
  )

  return (
    // Keyed by the document (DocumentsPage): another one fades in where this one was.
    <div ref={page} className="swap-in flex h-full min-w-0 flex-col" data-zen-mode={zen ? 'true' : undefined}>
      {zen ? (
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border/60 bg-surface px-3 pt-[env(safe-area-inset-top)] md:px-6">
          <Button size="sm" variant="ghost" icon={<Minimize2 className="h-4 w-4" />}
            onClick={toggleZen} aria-label={t('Exit Write Mode')} title={`${t('Exit Write Mode')} (${shortcutText('documents.zen')})`}>
            <span className="max-sm:sr-only">{t('Exit Write Mode')}</span>
          </Button>
          <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
            <h2 className="min-w-0 truncate text-base font-medium text-muted" title={server.path}>{server.title}</h2>
            <SaveStatus state={autosave.state} />
          </div>
          <Button size="sm" variant={sidekickOpen ? 'secondary' : 'ghost'} icon={<Sparkles className="h-4 w-4 text-accent" />}
            aria-label={t('AI sidekick')} aria-expanded={sidekickOpen}
            onClick={() => setSidekickOpen(true)}>
            <span className="max-sm:sr-only">{t('AI sidekick')}</span>
          </Button>
        </header>
      ) : (
        <DocumentHeader list={list} heading={heading}>
          <div className="hidden shrink-0 rounded-lg bg-surface-2 p-0.5 sm:inline-flex" role="radiogroup" aria-label={t('Editor')}>
            {(['rich', 'source'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => switchMode(m)}
                disabled={m === 'rich' && richIsLossy}
                title={m === 'rich' && richIsLossy ? t('This document uses HTML or footnotes, which only the Markdown editor keeps') : undefined}
                className={cn('flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium disabled:opacity-40',
                  mode === m ? 'bg-surface text-text shadow-soft' : 'text-muted hover:text-text')}>
                {m === 'rich' ? <Type className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
                {m === 'rich' ? t('Rich text') : 'Markdown'}
              </button>
            ))}
          </div>
          <Button size="icon" variant="ghost" className="shrink-0" onClick={toggleZen}
            aria-label={t('Write Mode')} title={`${t('Write Mode')} (${shortcutText('documents.zen')})`}>
            <Maximize2 className="h-4 w-4" />
          </Button>
          <PanelButton panel={panel} label={t('Outline, details and chat')}
            showLabel={t('Show the outline, details and chat')} hideLabel={t('Hide the outline, details and chat')}
            dot={agentEdit && <span role="status" aria-label={t('An agent edited this document')} className="absolute right-[20%] top-[20%] h-2 w-2 rounded-full bg-accent ring-2 ring-surface" />} />
          <ActionMenu actions={[
            { label: t('Write Mode'), icon: <Maximize2 />, onSelect: toggleZen },
            { label: t('History'), icon: <History />, onSelect: () => setHistoryOpen(true) },
            { label: t('New task'), icon: <ListPlus />, onSelect: () => setNewTask(true) },
            { label: t('Ask the assistant'), icon: <MessageSquare />, onSelect: askAi },
            { label: mode === 'rich' ? t('Edit as Markdown') : t('Edit as rich text'), icon: mode === 'rich' ? <Code2 /> : <Type />,
              onSelect: () => (mode === 'rich' ? switchMode('source') : richIsLossy ? toast({ message: t('This document uses HTML or footnotes, which only the Markdown editor keeps.') }) : switchMode('rich')) },
            { label: actions.pinned ? t('Unpin') : t('Pin to the top'), icon: actions.pinned ? <PinOff /> : <Pin />, onSelect: actions.togglePin },
            { label: keepActive ? t('Allow auto-archive') : t('Keep active'), icon: keepActive ? <ShieldOff /> : <ShieldCheck />, onSelect: () => void toggleKeepActive() },
            { label: t('Rename file'), icon: <Pencil />, onSelect: () => void actions.rename() },
            { label: t('Move to project or folder'), icon: <FolderInput />, onSelect: () => void actions.moveToFolder() },
            { label: t('Share'), icon: <Link2 />, onSelect: () => askShare({ kind: 'document', id: doc.id, title: server.title }) },
            { label: t('Download .md'), icon: <Download />, download: downloadUrl(server.path) },
            { label: t('Delete'), icon: <Trash2 />, danger: true, onSelect: () => void actions.confirmDelete() },
          ]} />
        </DocumentHeader>
      )}

      <div className="flex min-h-0 flex-1">
        <div className={cn('flex min-w-0 flex-1 flex-col', zen && 'mx-auto w-full max-w-3xl px-2 md:px-6')}>
          <SaveBanners state={autosave.state} error={autosave.error} actionError={actions.error}
            conflictText={t('This document was changed somewhere else (for example by an agent) while you were editing.')}
            onLoadOther={onLoadOther} onOverwrite={autosave.overwrite} onRetry={autosave.saveNow} />

          {/* A phone keeps the text high on the screen: a document without properties offers
              "+ Property" below its text instead of in a bar above it. Hidden in Zen Write Mode. */}
          {!zen && (desktop || showsProperties(server)) && (
            <PropertiesBar doc={server} projectId={project?.id ?? null} baseHash={autosave.baseHash} flush={autosave.flush} />
          )}
          {mode === 'rich' ? (
            <RichEditor initial={imagesToEditor(splitFrontMatter(autosave.text).body, server.path)} onChange={onRichChange} scrollKey={`doc:${doc.id}`}
              onError={(message) => toast({ message })} />
          ) : (
            <div className="min-h-0 flex-1">
              <CodeEditor path={server.path} value={autosave.text} onChange={autosave.setText} />
            </div>
          )}
          {!zen && !desktop && !showsProperties(server) && (
            <PropertiesBar doc={server} projectId={project?.id ?? null} baseHash={autosave.baseHash} flush={autosave.flush} edge="bottom" />
          )}
          {!zen && <HubList documentId={doc.id} />}
          {!zen && !(showInfo && wide) && <DocumentBacklinks documentId={doc.id} />}
        </div>
        {!zen && <SidePanel panel={panel} label={t('About this document')}>{info}</SidePanel>}
      </div>

      {/* Zen Write Mode slide-over AI sidekick drawer (Esc closes only this drawer, never Write Mode). */}
      <RadixDialog.Root open={zen && sidekickOpen} onOpenChange={setSidekickOpen}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/35" />
          <RadixDialog.Content aria-describedby={undefined}
            className="drawer-right fixed inset-y-0 right-0 z-50 flex w-[min(92vw,26rem)] flex-col border-l border-border bg-surface pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)] shadow-float focus:outline-none">
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
              <RadixDialog.Title className="flex items-center gap-1.5 text-sm font-semibold">
                <Sparkles className="h-4 w-4 text-accent" /> {t('AI sidekick')}
              </RadixDialog.Title>
              <Button size="icon" variant="ghost" aria-label={t('Close')} onClick={() => setSidekickOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{docChat}</div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>

      <Lingering value={historyOpen}>
        {() => <RevisionsDialog documentId={doc.id} unsaved={busy} onClose={() => setHistoryOpen(false)} />}
      </Lingering>
      <Lingering value={newTask}>
        {() => (
          <NewTaskDialog from={{ ref: documentLink(doc.id), title: server.title }} projectId={project?.id ?? null}
            properties={server.properties ?? {}} onClose={() => setNewTask(false)} />
        )}
      </Lingering>
    </div>
  )
}

export function DocumentEditor({ id, list }: { id: string; list?: ListToggle }) {
  const doc = useDocument(id)
  // The launcher's Recent.
  useRecordRecent(doc.data && { kind: 'document', id, title: doc.data.title, to: `/documents/${id}` })
  // The version being edited, and a counter that restarts the editing session.
  const [session, setSession] = useState<DocumentContent | null>(null)
  const [version, setVersion] = useState(0)
  const data = doc.data
  if (data && session === null) setSession(data) // first load

  const restart = (fresh: DocumentContent) => {
    setSession(fresh)
    setVersion((v) => v + 1)
  }
  /** Fetch the newest version from the server and edit that (drops local changes). */
  const loadOther = () => void doc.refetch().then((result) => result.data && restart(result.data))

  if (doc.isError) {
    return (
      <div className="p-8 text-sm">
        <p className="text-error">{errorMessage(doc.error)}</p>
        <Link to="/documents" className="mt-2 inline-block text-accent underline">{t('All documents')}</Link>
      </div>
    )
  }
  if (!data || !session) return null
  // A sketch (a drawing sheet) has its own view in the same frame.
  const Session = session.kind === 'sketch' ? SketchSession : EditorSession
  return (
    <Session key={version} doc={session} server={data} onServerChanged={() => restart(data)} onLoadOther={loadOther} list={list} />
  )
}
