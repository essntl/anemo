import { startTransition, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'
import { afterTransitions } from '@/lib/viewTransitions'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router'
import { AppWindow, ChevronLeft, ExternalLink, GitBranch, Star, X, PanelRight } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { NewChatButton } from '@/app/mobileNav'
import { useRecordRecent } from '@/app/recentStore'
import { fixRequest } from '@/components/diagrams/context'
import { ActionMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { Button } from '@/components/ui/Button'
import { promptDialog } from '@/components/ui/dialogs'
import { refreshTimeline, useDecide, useTimeline } from '@/features/agents/api'
import { pendingQuestion } from '@/features/agents/question'
import { useShellOutput } from '@/features/agents/shellOutput'
import { FullWidthToggle } from '@/features/appearance/fullWidth'
import { useFullWidth } from '@/features/appearance/useFullWidth'
import { useBrowserStatus } from '@/features/browser/api'
import { BrowserView } from '@/features/browser/BrowserView'
import { useBackLink } from '@/hooks/historyTrail'
import { isChatList } from '../chatList'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { ApprovalDock } from '@/features/agents/components/ApprovalCard'
import { RunActivity, RunPanel } from '@/features/agents/components/RunActivity'
import { type Mode, ModeSwitch, PermissionChip } from '@/features/agents/components/ModeSwitch'
import { noticeMemoryEvent } from '@/features/memory/memoryNotice'
import { ProfilePicker } from '@/features/profiles/components/ProfilePicker'
import { useResumeRun } from '@/features/runs/api'
import { useSettings } from '@/features/settings/api'
import { useProjects } from '@/features/tasks/api'
import { useReportAssistantActivity } from '@/lib/assistantActivity'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { useIslandVisible } from '@/features/island/islandStore'
import { setIslandAnchor } from '@/features/island/islandAnchor'
import {
  type ChatMessage,
  type Conversation,
  contextKey,
  conversationKey,
  conversationsKey,
  messagesKey,
  useBranch,
  useCancelRun,
  useChatContext,
  useCompact,
  useConversation,
  useEditLast,
  useMessages,
  useRegenerate,
  useSelectVersion,
  useSendTurn,
  useUpdateConversation,
} from '../api'
import { useChatActions } from '../chatActions'
import { TemporaryLabel } from '../temporary'
import { LiveTiming } from '../components/AnswerTiming'
import { EventCard } from '../components/EventCard'
import { AssistantMessage, UserBubble } from '../components/MessageBubble'
import { CompactionDivider } from '../components/CompactionDivider'
import { contextWarning, parseCompact } from '../compaction'
import { useChatCommands } from '../useChatCommands'
import { CodeCommandPanel } from '@/features/code/CommandPanel'
import { Composer } from '../components/Composer'
import { useChatModel } from '../chatModel'
import { ChatOptionsSheet } from '../components/ChatOptionsSheet'
import { ModelPicker } from '../components/ModelPicker'
import { ReasoningControl } from '../components/ReasoningControl'
import { type RunEvent, type RunStore, type RunView, shallowEqual, useRunSelector, useRunStore } from '../runStream'
import { withWaiting } from '../timing'
import { useStickToBottom } from '../useStickToBottom'
import { VIRTUAL_FROM, VirtualMessages } from '../components/VirtualMessages'

/** From this width up there is room for the browser next to the chat. */
const WIDE = '(min-width: 1024px)'

/** Opens the agent's browser for this chat in a window of its own. */
/** The live view without the streaming text, for the page (see LiveAnswer). */
function withoutText(view: RunView) {
  const { text: _text, reasoning: _reasoning, ...rest } = view
  return rest
}
const liveText = (view: RunView) => view.text
const liveReasoning = (view: RunView) => view.reasoning
const liveTextLength = (view: RunView) => view.text.length

/** The answer being written: the one part of the chat that re-renders for each delta. */
function LiveAnswer({ stream, onGrow, savedText, ...props }: Omit<ComponentProps<typeof AssistantMessage>, 'text' | 'reasoning'> & { stream: RunStore; onGrow: () => void; savedText: string }) {
  // Until the stream has replayed the run (it connects after the first draw), the text the server
  // keeps for the answer: the chat opens with its answer as far as it got, not empty and then
  // filling in (spec 30 §3, running-chat performance).
  const streamed = useRunSelector(stream, liveText)
  const text = streamed || savedText
  const reasoning = useRunSelector(stream, liveReasoning)
  useLayoutEffect(onGrow, [text, reasoning, onGrow])
  return <AssistantMessage {...props} text={text} reasoning={reasoning} />
}

/** What the assistant is doing (only the state), for anything that shows it, e.g. plugins. */
function ReportActivity({ stream, running }: { stream: RunStore; running: boolean }) {
  useReportAssistantActivity(running, useRunSelector(stream, liveTextLength))
  return null
}

function popOutBrowser(conversationId: string) {
  window.open(`/browser/${conversationId}`, `anemo-browser-${conversationId}`, 'popup,width=1320,height=940')
}

/** The chat's menu in its header: the same actions as in the sidebar and the overview. */
function ChatMenu({ conversation, extra }: { conversation: Conversation; extra?: MenuAction[] }) {
  const base = useChatActions(conversation)
  return <ActionMenu actions={extra?.length ? [...extra, ...base] : base} label={t('Chat actions')} />
}

/**
 * One chat. Keyed by the chat's id, so opening another chat starts fresh: a draft, a model
 * or mode picked for one chat, or an answer version being looked at never carries over to
 * the next.
 */
/** Browser storage: whether the run panel is shown beside a chat. */
const RUN_PANEL = "anemo.runPanel"

/** How many of a chat's last messages are drawn with the page; the rest follow (see `whole`). */
const FIRST_DRAWN = 6
/** How many more are drawn at each step after that. */
const DRAWN_STEP = 8

export function ConversationPage() {
  const { conversationId = '' } = useParams()
  return <Conversation key={conversationId} />
}

function Conversation() {
  const { conversationId = '' } = useParams()
  const navigate = useNavigate()
  const browser = useBrowserStatus()
  const island = useIslandVisible((s) => s.visible)
  const wide = useMediaQuery(WIDE)
  const desktop = useMediaQuery(DESKTOP)
  // Settings > Appearance > Full width, or this page's own button.
  const fullWidth = useFullWidth('chat')
  const [browserOpen, setBrowserOpen] = useState(false)
  // The run panel beside the chat (wide screens), remembered on this device.
  const [runPanel, setRunPanel] = useState(() => { try { return localStorage.getItem(RUN_PANEL) === "1" } catch { return false } })
  const toggleRunPanel = () => {
    try { localStorage.setItem(RUN_PANEL, runPanel ? "0" : "1") } catch { /* no storage: just not remembered */ }
    setRunPanel(!runPanel)
  }
  const qc = useQueryClient()
  const conversation = useConversation(conversationId)
  // The launcher's Recent.
  useRecordRecent(conversation.data && { kind: 'chat', id: conversation.data.id, title: conversation.data.title, to: `/c/${conversation.data.id}` })
  const messages = useMessages(conversationId)
  // A new list (refetched while a run goes on) is drawn at low priority: React can pause it
  // for a frame of the page's transition instead of drawing it in one long task.
  const history = useDeferredValue(messages.data)
  const settings = useSettings()
  const send = useSendTurn()
  const compact = useCompact()
  const chatContext = useChatContext(conversationId)
  const cancel = useCancelRun()
  const regenerate = useRegenerate()
  const selectVersion = useSelectVersion()
  // Earlier answers being looked at (message id -> version). The last answer's version
  // is switched on the server instead, since the chat goes on from it.
  const [viewing, setViewing] = useState<Record<string, number>>({})
  const view = (messageId: string, version: number | null) =>
    setViewing((old) => {
      const next = { ...old }
      if (version === null) delete next[messageId]
      else next[messageId] = version
      return next
    })
  const editLast = useEditLast()
  const branch = useBranch()
  const projects = useProjects()
  const update = useUpdateConversation()
  const rename = async () => {
    const current = conversation.data
    if (!current) return
    const title = await promptDialog({ title: t('Rename chat'), label: t('Title'), initial: current.title, confirmLabel: t('Rename') })
    if (title && title !== current.title) update.mutate({ id: current.id, body: { title } })
  }
  const [modelOverride, setModelOverride] = useState<string | null>(null)
  const [modeOverride, setModeOverride] = useState<Mode | null>(null)
  const mode: Mode = modeOverride ?? (conversation.data?.default_mode === 'agent' ? 'agent' : 'chat')
  // undefined: not changed here, use the conversation's profile.
  const [profileOverride, setProfileOverride] = useState<string | null | undefined>(undefined)
  const profileId = profileOverride !== undefined ? profileOverride : (conversation.data?.profile_id ?? null)
  const resume = useResumeRun()

  const activeRunId = conversation.data?.active_run_id ?? null
  const modelId = modelOverride ?? conversation.data?.model_id ?? null
  const defaultModelId = settings.data?.models.chat ?? null
  const chatModel = useChatModel(modelId ?? defaultModelId)

  const onFinished = (view: RunView) => {
    // Show the final state immediately, then reconcile with the server copy.
    qc.setQueryData<ChatMessage[]>(messagesKey(conversationId), (old) =>
      old?.map((m) =>
        m.run_id === activeRunId
          ? { ...m, text: view.text, reasoning: view.reasoning || null, error: view.error,
              status: view.status === 'completed' ? 'complete' : view.status }
          : m,
      ),
    )
    void qc.invalidateQueries({ queryKey: messagesKey(conversationId) })
    void qc.invalidateQueries({ queryKey: conversationKey(conversationId) })
    void qc.invalidateQueries({ queryKey: conversationsKey })
    void qc.invalidateQueries({ queryKey: contextKey(conversationId) })
  }
  const appendShellOutput = useShellOutput((s) => s.append)
  const onEvent = (event: RunEvent) => {
    noticeMemoryEvent(event, () => void qc.invalidateQueries({ queryKey: ['memories'] }))
    if (event.type === 'chat.compacted') {
      // The turn summarized the chat before answering: show where.
      void qc.invalidateQueries({ queryKey: messagesKey(conversationId) })
      void qc.invalidateQueries({ queryKey: contextKey(conversationId) })
      return
    }
    if (event.type === 'tool.progress') {
      appendShellOutput(String(event.data.tool_call_id), String(event.data.text ?? ''))
      return
    }
    if (activeRunId && /^(tool|approval|plan)\.|^run\.(status|pause)/.test(event.type)) {
      void refreshTimeline(qc, activeRunId)
    }
  }
  const stream = useRunStore(activeRunId, onFinished, onEvent)
  // All but the text: the page doesn't re-render for every delta (LiveAnswer does).
  const live = useRunSelector(stream, withoutText, shallowEqual)
  // The agent asked something: a message is the answer.
  const question = pendingQuestion(useTimeline(activeRunId).data?.tool_calls)
  const answer = useDecide(activeRunId ?? '')

  // Whichever signal arrives first (this run's stream or the app-wide event),
  // make sure the finished message is reloaded once the run is no longer active.
  const previousRun = useRef(activeRunId)
  useEffect(() => {
    // Also when a run starts that this page didn't start (an event woke the chat): its
    // turn is not in the list yet.
    if ((previousRun.current && !activeRunId) || (activeRunId && activeRunId !== previousRun.current)) {
      void qc.invalidateQueries({ queryKey: messagesKey(conversationId) })
    }
    previousRun.current = activeRunId
  }, [activeRunId, conversationId, qc])
  // A chat opens with its last few messages; the earlier ones (each with its markdown and
  // highlighted code) are drawn once the page's transition is over, a few at a time, in
  // transitions React can interrupt. Drawing a long history in the frame the page animation
  // starts made every switch to a busy chat stutter (spec 30 §3, running-chat performance).
  const [drawn, setDrawn] = useState(FIRST_DRAWN)
  const total = history?.length ?? 0
  const whole = drawn >= total
  useEffect(() => {
    if (whole) return
    let current = true
    void afterTransitions().then(() => {
      if (current) startTransition(() => setDrawn((n) => n + DRAWN_STEP))
    })
    return () => {
      current = false
    }
  }, [whole, drawn])

  // A chat left scrolled up opens there again (spec 30); it is put back once the whole
  // history is there (until then the chat is not tall enough).
  const { ref: scrollRef, follow } = useStickToBottom(`${total}:${Math.min(drawn, total)}`, `chat:${conversationId}`)

  const list = history ?? []
  // Messages already there when the chat opened stay still; new ones rise into place.
  const [seen, setSeen] = useState<{ chat: string; ids: Set<string> } | null>(null)
  if (history && seen?.chat !== conversationId) {
    setSeen({ chat: conversationId, ids: new Set(history.map((m) => m.id)) })
  }
  const enter = (id: string) => (seen?.ids.has(id) ? undefined : 'msg-in')
  const lastAssistant = [...list].reverse().find((m) => m.role === 'assistant')
  const lastUser = [...list].reverse().find((m) => m.role === 'user')
  // Nothing (a compaction) came after the last answer.
  const answerIsLast = Boolean(lastAssistant) && list[list.length - 1]?.id === lastAssistant?.id
  // The last message can be edited when it is the one the last answer replied to.
  const canEditLast = !activeRunId && answerIsLast && lastUser && !lastUser.event && lastAssistant && lastAssistant.seq === lastUser.seq + 1
  const project = projects.data?.find((p) => p.id === conversation.data?.project_id)
  const warning = contextWarning(chatContext.data)
  const sendMessage = (text: string, attachmentIds: string[] = [], referenceIds: string[] = [], skillId: string | null = null) =>
    question
      ? answer.mutateAsync({ approvalId: question.approval!.id, decision: 'approve', answer: text })
      : paused && activeRunId
        ? resume.mutateAsync({ runId: activeRunId, message: text })
        : parseCompact(text) && !attachmentIds.length
          // /compact [focus]: summarizes the chat, sends no message.
          ? compact.mutateAsync({ conversationId, focus: parseCompact(text)?.focus ?? null })
          : send.mutateAsync({ conversationId, text, modelId: modelOverride, attachmentIds, referenceIds, mode, profileId, skillId })
  const lastMessage = list[list.length - 1]
  // The slash commands: the same state as the controls under the box (one source of truth).
  const commands = useChatCommands({
    conversation: conversation.data,
    modelId,
    defaultModelId,
    setModel: setModelOverride,
    mode,
    setMode: setModeOverride,
    profileId,
    setProfile: setProfileOverride,
    canRetry: !activeRunId && answerIsLast,
    lastSeq: lastMessage?.seq ?? null,
    compact: (focus) => sendMessage(`/compact ${focus}`.trim()),
  })
  const actionError = send.error ?? compact.error ?? regenerate.error ?? selectVersion.error ?? cancel.error ?? resume.error ?? editLast.error ?? branch.error ?? answer.error
  // A paused agent run: a message resumes it (the agent reads the message first).
  const paused = Boolean(activeRunId) && live.status === 'paused'
  // What the assistant is doing (only the state), for anything that shows it, e.g. plugins.

  // Phones while the Dynamic Island shows: the header takes two rows (see below).
  const stacked = island && !desktop
  // Back is up, not history: always to the chat list, whatever the way in (Home, the Inbox,
  // search, More's Recent, a link). Through history only when the page before was that list,
  // so it comes back as it was. Going back to where the chat was opened from led to Home, and
  // Chats from there reopened this chat: a loop with no way to another chat (Artem, 30 Nov).
  const back = useBackLink(isChatList)
  const title = (
    // Beside the Island (desktop) the title stops short of it, in the middle of the header.
    <h1 className={cn('flex min-w-0 flex-1 items-center gap-2 text-lg font-semibold max-md:text-base',
      !stacked && 'island-clear-left [--island-gap:3rem] md:[--island-gap:2rem]', stacked && 'text-base')}>
      {project && <span className="h-2 w-2 shrink-0 rounded-full sm:hidden" style={{ backgroundColor: project.color }} aria-hidden />}
      {/* The title is a button: press it to rename the chat. */}
      {conversation.data ? (
        <button type="button" title={t('Rename')} aria-label={t('Rename “{title}”', { title: conversation.data.title })} onClick={() => void rename()}
          className="-ml-1.5 min-w-0 truncate rounded-md px-1.5 py-1 font-semibold press-row pointer-coarse:min-h-11">
          {conversation.data.title}
        </button>
      ) : ' '}
      {conversation.data?.temporary && <TemporaryLabel conversation={conversation.data} />}
      {project && (
        <span className="hidden shrink-0 items-center gap-1 text-xs font-normal text-muted sm:inline-flex">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: project.color }} /> {project.name}
        </span>
      )}
    </h1>
  )
  // The agent run the panel is about: the one going on, else the last one in the chat.
  const panelRunId = activeRunId ?? [...list].reverse().find((m) => m.mode === "agent" && m.run_id)?.run_id ?? null
  const showRunPanel = runPanel && wide && Boolean(panelRunId) && !browserOpen
  // On phones Star (already in useChatActions) and Browser move into the ⋯ menu so the title has room.
  const mobileMenuExtras: MenuAction[] = !desktop && browser.data?.available
    ? [{ label: t('The agent’s browser'), icon: <AppWindow />, onSelect: () => void navigate(`/browser/${conversationId}`) }]
    : []
  const tools = (
    <>
      <FullWidthToggle page="chat" />
      {panelRunId && wide && (
        <Button size="icon" variant={showRunPanel ? "secondary" : "ghost"} aria-label={t('Run details')} aria-pressed={showRunPanel}
          title={t('The run’s plan and changed files')} onClick={() => { if (browserOpen) { setBrowserOpen(false); if (runPanel) return } toggleRunPanel() }}>
          <PanelRight className="h-4 w-4" />
        </Button>
      )}
      {browser.data?.available && (
        // The agent's browser: beside the chat when there is room, else on its own page (in ⋯ on phones).
        <Button size="icon" variant={browserOpen && wide ? 'secondary' : 'ghost'} aria-label={t('Browser')} aria-pressed={browserOpen && wide}
          className="max-md:hidden"
          title={t('The agent’s browser')} onClick={() => (wide ? setBrowserOpen(!browserOpen) : void navigate(`/browser/${conversationId}`))}>
          <AppWindow className="h-4 w-4" />
        </Button>
      )}
      {conversation.data && (
        <Button
          size="icon"
          variant="ghost"
          className="max-md:hidden"
          aria-label={conversation.data.pinned ? t('Remove from favorites') : t('Add to favorites')}
          aria-pressed={conversation.data.pinned}
          onClick={() => update.mutate({ id: conversationId, body: { pinned: !conversation.data?.pinned } })}
        >
          <Star className={cn('h-4 w-4', conversation.data.pinned && 'fill-current text-warning')} />
        </Button>
      )}
    </>
  )

  /** One message of the history (windowed in a long chat, VirtualMessages). */
  const renderMessage = (m: (typeof list)[number]) => {
    if (m.role === 'compaction') {
      return <div key={m.id} className={enter(m.id)}><CompactionDivider message={m} /></div>
    }
    if (m.role === 'user' && m.event) {
      return <div key={m.id} className={enter(m.id)}><EventCard event={m.event} /></div>
    }
    if (m.role === 'user') {
      return (
        <div key={m.id} className={enter(m.id)}>
          <UserBubble text={m.text} attachments={m.attachments} references={m.references} skill={m.skill}
            page={m.page ? { summary: m.page, conversationId, messageId: m.id } : null}
            onEdit={canEditLast && m.id === lastUser?.id
              ? (text) => editLast.mutate({ conversationId, text, modelId: modelOverride })
              : undefined} />
        </div>
      )
    }
    const isLive = m.run_id === activeRunId && m.status === 'streaming'
    const liveTiming = isLive && m.timing ? withWaiting(m.timing, live.waiting) : null
    return (
      <div key={m.id} className={enter(m.id)}>
        {isLive ? (
          <LiveAnswer
            stream={stream}
            savedText={m.text}
            onGrow={follow}
            status={live.status === 'queued' || live.status === 'running' ? 'streaming' : live.status}
            error={live.error}
            modelLabel={live.modelLabel}
            notice={live.notice}
            activity={m.mode === 'agent' && m.run_id ? (
              <RunActivity runId={m.run_id} live docked
                timer={liveTiming && <LiveTiming timing={liveTiming} paused={live.status === 'paused'} />} />
            ) : undefined}
            questions={live.questions}
            timing={liveTiming}
          />
        ) : (() => {
          const versions = m.versions ?? []
          const isLast = m.id === lastAssistant?.id && answerIsLast
          const index = Math.min(viewing[m.id] ?? m.version, Math.max(versions.length - 1, 0))
          // Another answer than the one the chat goes on from (only looked at).
          const other = versions.length > 1 && index !== m.version ? versions[index] : null
          const shown = other ?? m
          const select = (version: number) => {
            if (!isLast || activeRunId) return view(m.id, version === m.version ? null : version)
            view(m.id, version) // shown at once, then kept by the server
            selectVersion.mutate({ conversationId, messageId: m.id, version },
              { onSettled: () => view(m.id, null) })
          }
          return (
            <AssistantMessage
              key={index}
              text={shown.text}
              reasoning={shown.reasoning}
              status={shown.status}
              error={shown.error}
              modelLabel={shown.model_label}
              questions={shown.questions}
              files={shown.attachments}
              timing={shown.timing}
              activity={shown.mode === 'agent' && shown.run_id ? <RunActivity runId={shown.run_id} live={false} /> : undefined}
              versions={versions.length > 1 ? { index, count: versions.length, onSelect: select } : undefined}
              onRegenerate={
                isLast && !activeRunId && !other
                  ? () => regenerate.mutate({ conversationId, modelId: modelOverride })
                  : undefined
              }
              onBranch={other ? undefined : () =>
                branch.mutate({ conversationId, uptoSeq: m.seq }, { onSuccess: (copy) => void navigate(`/c/${copy.id}`) })
              }
              onFixDiagram={activeRunId || question ? undefined : (problem) =>
                send.mutate({ conversationId, text: fixRequest(problem), modelId: modelOverride, mode, profileId })
              }
            />
          )
        })()}
      </div>
    )
  }

  return (
    // From `md` up the chat (and what opens beside it) is one panel on the ground, like the sidebar.
    // chat-panel, glass: the background of Settings > Appearance shows through (styles/appearance.css).
    <div className="chat-panel glass flex h-full md:mx-3 md:my-3 md:h-[calc(100%-1.5rem)] md:overflow-hidden md:rounded-panel md:border md:border-border md:bg-surface md:shadow-soft">
      {/* Keyed by the chat (ConversationPage): another chat fades in where this one was. */}
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="chat-header shrink-0 border-b border-border/60">
        {/* Beside the title (not stacked) the Dynamic Island sits on this row, centred on it
            and clear of the buttons (features/island/islandAnchor.ts), not on the page column,
            which also holds what opens beside the chat. */}
        <div ref={stacked ? undefined : setIslandAnchor} className="flex h-12 items-center gap-1 px-1.5 md:h-14 md:px-6">
          {/* A phone or a tablet upright has no Chats panel beside the chat: back to the list
              (spec 28 §3, §4). */}
          <Link to="/chats" onClick={back} aria-label={t('Back')} title={t('Back')}
            className="press flex h-11 w-11 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-hover hover:text-text md:h-10 md:w-10 lg:hidden pointer-coarse:h-11 pointer-coarse:w-11">
            <ChevronLeft className="h-5 w-5" />
          </Link>
          {!stacked && title}
          {/* The chat's buttons keep to the right edge, whatever the title's width. */}
          <div data-island-end className="ml-auto flex shrink-0 items-center gap-0.5 md:gap-1">
            {!stacked && tools}
            {conversation.data && <ChatMenu conversation={conversation.data} extra={mobileMenuExtras} />}
            <NewChatButton />
          </div>
        </div>
        {/* On a phone the Dynamic Island takes the middle of the bar, so the title and its
            buttons move to a slim row underneath instead of being squeezed beside it. */}
        {stacked && (
          <div className="-mt-1 flex h-10 items-center gap-1 pl-3 pr-1.5">
            {title}
            {tools}
          </div>
        )}
      </header>

      {/* relative: what is positioned in the history (an sr-only label, a tooltip) is placed and
          clipped in here; otherwise it lands on the page under the chat and makes it scroll. */}
      <ReportActivity stream={stream} running={Boolean(activeRunId) && !paused && !question} />
      <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto">
        <div className={cn('mx-auto flex flex-col gap-(--msg-gap) px-4 py-5 md:px-6 md:py-8', fullWidth ? 'full-width max-w-none md:px-10' : 'max-w-chat')}>
          {conversation.data?.branched_from_id && (
            <Link to={`/c/${conversation.data.branched_from_id}`}
              className="flex items-center gap-1.5 self-center rounded-full bg-surface-2 px-3 py-1 text-xs text-muted hover:text-text">
              <GitBranch className="h-3.5 w-3.5" /> {t('Branched from another chat')}
            </Link>
          )}
          {list.length >= VIRTUAL_FROM ? (
            <VirtualMessages items={list} scroller={scrollRef} render={renderMessage} onResize={follow}
              // From the end: a chat left scrolled up is put back from there by useStickToBottom
              // (the place kept is the distance from the end).
              initialOffset={Number.MAX_SAFE_INTEGER} />
          ) : (
            (whole ? list : list.slice(-drawn)).map(renderMessage)
          )}
        </div>
      </div>

      <div className={cn('mx-auto w-full px-3 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:px-6 md:pb-6', fullWidth ? 'max-w-none md:px-10' : 'max-w-chat')}>
        {actionError && <p className="mb-2 text-center text-sm text-error">{errorMessage(actionError)}</p>}
        {warning && !activeRunId && <p className="mb-2 text-center text-xs text-muted">{warning}</p>}
        {/* What the agent waits for stays in sight here, whatever the chat is scrolled to. */}
        <ApprovalDock runId={activeRunId} />
        <Composer
          running={Boolean(activeRunId) && !paused && !question}
          placeholder={question ? t('Answer the agent’s question…') : paused ? t('Paused. Send a message to resume with it…') : undefined}
          conversationId={conversationId}
          // Unsent text stays with this chat (lib/drafts.ts, spec 30).
          draftKey={`chat:${conversationId}`}
          // Not when the message answers the agent's question or resumes a paused run.
          skills={!question && !paused}
          // An answer to the agent, or a message to resume with, is text.
          filesOnly={!question && !paused}
          onSkillChange={(skill) => skill?.mode === 'agent' && setModeOverride('agent')}
          onSend={sendMessage}
          commands={!question && !paused ? commands : undefined}
          onStop={() => activeRunId && cancel.mutate(activeRunId)}
          controls={{
            mode: <ModeSwitch mode={mode} onChange={setModeOverride} />,
            summary: chatModel.name,
            detail: chatModel.level,
            options: [
              { key: 'model', node: <ModelPicker value={modelId} defaultModelId={defaultModelId} onChange={setModelOverride} /> },
              ...(chatModel.reasons ? [{ key: 'reasoning', node: <ReasoningControl /> }] : []),
              ...(mode === 'agent' ? [
                { key: 'permissions', agent: true, node: <PermissionChip profileId={profileId} /> },
                { key: 'profile', agent: true, node: <ProfilePicker value={profileId} onChange={setProfileOverride} /> },
              ] : []),
            ],
            sheet: (state) => (
              <ChatOptionsSheet {...state} modelId={modelId ?? defaultModelId} defaultModelId={defaultModelId} onModel={setModelOverride}
                mode={mode} profileId={profileId} onProfile={setProfileOverride} />
            ),
          }}
        />
      </div>
    </div>
    {showRunPanel && panelRunId && (
      <aside aria-label={t('Run details')} className="flex h-full w-80 shrink-0 flex-col border-l border-border">
        <div className="flex h-12 shrink-0 items-center border-b border-border pl-5 pr-2 md:h-14">
          <h2 className="flex-1 text-base font-semibold">{t('This run')}</h2>
          <Button size="icon" variant="ghost" aria-label={t('Hide run details')} onClick={toggleRunPanel}><X className="h-4 w-4" /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto"><RunPanel runId={panelRunId} /></div>
      </aside>
    )}
    {browserOpen && wide && (
      <aside aria-label={t('The agent’s browser')} className="h-full w-[46%] min-w-[420px] max-w-[900px] shrink-0 border-l border-border">
        <BrowserView conversationId={conversationId}
          actions={
            <>
              <Button size="icon" variant="ghost" aria-label={t('Open in a separate window')} title={t('Open in a separate window')}
                onClick={() => { popOutBrowser(conversationId); setBrowserOpen(false) }}>
                <ExternalLink className="h-4 w-4" />
              </Button>
              <Button size="icon" variant="ghost" aria-label={t('Hide browser')} onClick={() => setBrowserOpen(false)}>
                <X className="h-4 w-4" />
              </Button>
            </>
          } />
      </aside>
    )}
    {/* /usage and /context (spec 45): Claude Code's answer, from the Code computer. */}
    <CodeCommandPanel />
    </div>
  )
}
