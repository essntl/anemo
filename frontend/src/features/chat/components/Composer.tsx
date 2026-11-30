import { lazy, Suspense, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, Fragment, type DragEvent, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ClipboardPaste, MessagesSquare, Paperclip, PenLine, Plus, Settings2, SlidersHorizontal, Square, SquareSlash, X } from 'lucide-react'
import { Lingering } from '@/components/ui/Lingering'
import { MESSAGE_BOX, MESSAGE_BOX_BORDER, MESSAGE_TEXT, SendButton } from '@/components/ui/MessageBox'
import { toast } from '@/components/ui/toast'
import { DictationButton } from '@/features/dictation/DictationButton'
import { dictation } from '@/features/dictation/dictationStore'
import { useDictationMessageBox } from '@/features/dictation/useDictationMessageBox'
import { type Skill, useSlashSkills } from '@/features/profiles/api'
import { matchesShortcut, SHORTCUTS } from '@/features/shortcuts/registry'
import { SkillIcon } from '@/features/skills/icons'
import { localSkills, matchSkills, slashQuery, typedCommand } from '@/features/skills/slash'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useToastLift } from '@/components/ui/useToastLift'
import { cn } from '@/lib/cn'
import { draftOf, saveDraft } from '@/lib/drafts'
import { t } from '@/lib/i18n'
import { COMMANDS, type CommandHost, type CommandOption, type CommandSpec, commandOf, matchCommands, matchOptions } from '../commands'
import { LIST_MAX, type MenuPlacement, placeMenu, visibleArea } from '../menuPlacement'
import { canReadClipboard, clipboardImages, isTextField, pastedFiles } from '../pastedFiles'
import { MAX_ATTACHMENTS, type UploadedAttachment, useAttachments } from '../useAttachments'
import { AttachmentChip } from './AttachmentChip'
import { type ChatRef, ChatPickerDialog, MAX_REFERENCES, ReferenceChip } from './ChatReference'

// Opened now and then: loaded when first opened, with the sketch renderer it needs.
const SketchPickerDialog = lazy(() =>
  import('@/features/sketch/SketchPickerDialog').then((m) => ({ default: m.SketchPickerDialog })),
)
const sketchForChat = (...args: Parameters<typeof import('@/features/sketch/ensurePreview').sketchForChat>) =>
  import('@/features/sketch/ensurePreview').then((m) => m.sketchForChat(...args))

/** What a page can ask the message box to do. */
export interface ComposerHandle {
  /** Answer with this skill, keeping what is typed. */
  useSkill: (skill: Skill) => void
}

interface ComposerProps {
  handle?: Ref<ComposerHandle>
  /**
   * `referenceIds`: other chats to give the model as context for this message.
   * `skillId`: the skill chosen with / to answer it with.
   * The box is cleared at once; when the returned promise rejects (the send failed), the
   * message, its files, chats and skill are put back so nothing is lost.
   */
  onSend: (text: string, attachmentIds: string[], referenceIds: string[], skillId: string | null) => void | Promise<unknown>
  onStop?: () => void
  running: boolean
  disabled?: boolean
  /** Whether a message may be just files, with no text (not for an answer to the agent). Default true. */
  filesOnly?: boolean
  placeholder?: string
  /** Text the box starts with (e.g. a question about a document). */
  initialText?: string
  /**
   * Where unsent text is kept on this device (lib/drafts.ts), e.g. `chat:<id>`: the box
   * starts with it (unless `initialText` is given) and keeps it as it is typed, so leaving
   * the chat or reloading loses nothing. Sending clears it.
   */
  draftKey?: string
  /** Attachments the box starts with (e.g. a sketch's image). */
  initialAttachments?: UploadedAttachment[]
  /** The controls under the text box: the mode switch, the model and the like. */
  controls?: ComposerControls
  /** The chat this composer belongs to: it cannot reference itself. */
  conversationId?: string
  /** Offer skills with / (not when the message answers an agent's question). Default true. */
  skills?: boolean
  /** A skill was chosen (e.g. to switch to Agent mode for one that needs tools). */
  onSkillChange?: (skill: Skill | null) => void
  /** Take the focus when shown (not on touch screens). Default true; off for a chat beside something you type in. */
  autoFocus?: boolean
  /** Built-in slash commands (/model, /rename, …), offered before the skills (features/chat/commands.ts). */
  commands?: CommandHost
}

/** One line of the / menu: a command, a choice for one, a command to run with what was typed, or a skill. */
type MenuEntry =
  | { kind: 'command'; spec: CommandSpec }
  | { kind: 'option'; spec: CommandSpec; option: CommandOption }
  | { kind: 'run'; spec: CommandSpec; arg: string }
  | { kind: 'skill'; skill: Skill & { command?: string } }

/** One control under the text box: a model picker, the reasoning level, a profile. */
export interface ComposerControl {
  key: string
  node: ReactNode
  /** It belongs to the agent: it comes first, next to the mode switch. */
  agent?: boolean
}

export interface ComposerControls {
  /** Chat or Agent: always in the row. */
  mode?: ReactNode
  /** The rest, in the row of a wide box. */
  options?: ComposerControl[]
  /**
   * The same on a narrow box (a phone), where they don't fit the row: a sheet that one
   * button in the row opens. The box says when it is open.
   */
  sheet?: (state: { open: boolean; onOpenChange: (open: boolean) => void }) => ReactNode
  /** What that button says: the model's name. */
  summary?: string
  /** Said after it, quieter, where there is room: the reasoning level. */
  detail?: string
}

/** Below this width (px) of the box itself, the options are in a sheet. */
const NARROW = 640
/** From this width the sheet's button has room for its detail too. */
const ROOMY = 440
/** Below this one it has no room for words at all: it is an icon. */
const TIGHT = 340

/** The width of an element, or null where it can't be measured (not laid out yet). */
function useWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  // Before the first paint, so a phone never shows the wide row for a moment.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(el.getBoundingClientRect().width || null))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}

const ADD_ITEM = 'flex w-full items-center gap-3 rounded-control px-2.5 py-2 text-left text-base font-medium press-row disabled:opacity-40 pointer-coarse:py-2.5'

/** The box grows with the text up to this height (px), then scrolls. */
const MAX_HEIGHT = 240

export function Composer({
  handle, onSend, onStop, running, disabled, filesOnly = true, placeholder, initialText, initialAttachments, controls, conversationId, skills: skillsOn = true, onSkillChange, autoFocus = true,
  commands: commandHost, draftKey,
}: ComposerProps) {
  const [text, setText] = useState(() => initialText || (draftKey ? draftOf(draftKey) : ''))
  // The draft follows the box (and goes when it is sent and the box is empty).
  useEffect(() => {
    if (draftKey) saveDraft(draftKey, text)
  }, [draftKey, text])
  const [dragging, setDragging] = useState(false)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const width = useWidth(rootRef)
  // Notices rise above the box where it is docked at the bottom (a chat), not over it.
  useToastLift(rootRef)
  const narrow = width !== null && width < NARROW
  const options = controls?.options ?? []
  // A narrow box at rest is one line: "+", the text, the microphone and send. Being
  // used (the focus is in it, something is typed or attached, one of its menus is
  // open), it opens up: the text moves a line up and the controls appear under it.
  const [focused, setFocused] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)
  // A tap on one of the box's own buttons is not leaving it, even where the browser
  // takes the focus away without giving it to the button (Safari).
  const pressedInside = useRef(false)
  useEffect(() => {
    if (!narrow) return
    const onPointerDown = (e: PointerEvent) => {
      const root = rootRef.current
      pressedInside.current = Boolean(root?.contains(e.target as Node))
      if (!pressedInside.current && !root?.contains(document.activeElement)) setFocused(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [narrow])
  const files = useAttachments(initialAttachments)
  // The sketch picker (the + menu): a sketch's image as an attachment.
  const [pickingSketch, setPickingSketch] = useState(false)
  const queryClient = useQueryClient()
  const [references, setReferences] = useState<ChatRef[]>([])
  const [picking, setPicking] = useState(false)
  // The "+" menu: attach files, reference a chat, use a skill.
  const [adding, setAdding] = useState(false)
  // Touch screens: the on-screen keyboard has its own send flow, so Enter adds a line
  // and the box doesn't grab focus (which would pop the keyboard up on every visit).
  const touch = useMediaQuery('(pointer: coarse)')
  // Dictated text lands here when no other text field had the focus.
  useDictationMessageBox(textRef, (said) => setText((now) => (now ? `${now} ${said}` : said)))

  // Skills: typing / at the start opens a menu of them; the chosen one is shown as a chip.
  const allSkills = useSlashSkills()
  // In the app's language: "/план" calls the Plan skill (the English command works too).
  const slashSkills = skillsOn ? localSkills(allSkills) : []
  const [skill, setSkill] = useState<Skill | null>(null)
  const [active, setActive] = useState(0)
  // The text for which the menu was closed with Escape (it stays closed until that changes).
  const [dismissed, setDismissed] = useState<string | null>(null)
  // Text typed before the menu was opened with the / button: it comes back after the choice.
  const [carried, setCarried] = useState('')
  const query = skill ? null : slashQuery(text)
  const matches = query === null ? [] : matchSkills(slashSkills, query)
  // Commands first: what the page has, as the composer shows them.
  const available = commandHost && !skill ? COMMANDS.filter((c) => commandHost.names.includes(c.name)) : []
  const typedCommandLine = available.length ? commandOf(available, text) : null
  let entries: MenuEntry[] = []
  if (typedCommandLine) {
    const { spec, arg } = typedCommandLine
    entries = spec.arg === 'choice'
      ? matchOptions(commandHost?.options(spec.name) ?? [], arg).map((option) => ({ kind: 'option', spec, option }))
      : [{ kind: 'run', spec, arg }]
  } else if (query !== null) {
    entries = [
      ...matchCommands(available, query).map((spec): MenuEntry => ({ kind: 'command', spec })),
      ...matches.map((s): MenuEntry => ({ kind: 'skill', skill: s })),
    ]
  }
  const menuOpen = (query !== null || typedCommandLine !== null) && dismissed !== text && (slashSkills.length > 0 || available.length > 0)
  const menuId = useId()
  const chosen = skillsOn ? skill : null
  // Above the box where it fits, else where there is room (the new chat screen has the box
  // near the top): measured before it is painted, so it is never shown cut off.
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [placement, setPlacement] = useState<MenuPlacement>({ below: false, listMax: LIST_MAX })
  useLayoutEffect(() => {
    if (!menuOpen) return
    const place = () => {
      const root = rootRef.current
      const menu = menuRef.current
      const list = listRef.current
      const box = root?.getBoundingClientRect()
      if (!root || !menu || !list || !box?.height) return // not laid out
      const next = placeMenu(box, visibleArea(root), menu.offsetHeight - list.offsetHeight, list.scrollHeight)
      setPlacement((p) => (p.below === next.below && p.listMax === next.listMax ? p : next))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [menuOpen, matches.length])

  const chooseSkill = (next: Skill | null, rest = carried) => {
    setSkill(next)
    setText(rest)
    setCarried('')
    setActive(0)
    onSkillChange?.(next)
    textRef.current?.focus()
  }
  useImperativeHandle(handle, () => ({ useSkill: (next) => chooseSkill(next, slashQuery(text) === null ? text : carried) }))

  /** Run a command: nothing is sent; the page says what changed in a small confirmation. */
  const runCommand = (spec: CommandSpec, value: string) => {
    setActive(0)
    if (spec.name === 'help') {
      setText('/') // the menu with every command and skill
      return
    }
    const before = text
    setText('')
    if (spec.name === 'voice') {
      void dictation.start(textRef.current)
      return
    }
    void Promise.resolve()
      .then(() => commandHost?.run(spec.name, value))
      .then((said) => { if (said) toast({ message: said, duration: 2500 }) })
      .catch(() => setText((now) => now || before)) // the page shows why; the command comes back
    textRef.current?.focus()
  }

  const chooseEntry = (entry: MenuEntry) => {
    if (entry.kind === 'skill') chooseSkill(entry.skill)
    else if (entry.kind === 'option') runCommand(entry.spec, entry.option.value)
    else if (entry.kind === 'run') {
      if (entry.spec.arg === 'text' && !entry.arg.trim()) return // /rename needs a title
      runCommand(entry.spec, entry.arg.trim())
    } else if (entry.spec.arg === 'none') runCommand(entry.spec, '')
    else {
      // Its choices (or its text) come next.
      setText(`/${entry.spec.name} `)
      setActive(0)
      textRef.current?.focus()
    }
  }

  const onChange = (value: string) => {
    // "/study " typed or pasted in full: the same as choosing it from the menu (a command
    // of the same name wins; the skill stays in the menu's Skills group).
    const typed = !skill && skillsOn && !commandOf(available, value) ? typedCommand(slashSkills, value) : null
    if (typed) chooseSkill(typed.skill, typed.rest || carried)
    else if (carried && slashQuery(value) === null) {
      // The slash was deleted or the menu left otherwise: the earlier text comes back.
      setText(value ? `${value} ${carried}` : carried)
      setCarried('')
    } else {
      setText(value)
      setActive(0)
    }
  }

  // Grow with the content up to a limit; only then can it scroll. (On phones the measured
  // height can come out a fraction short, which left an empty box scrollable by a pixel.)
  useEffect(() => {
    const el = textRef.current
    if (!el) return
    // Empty: one row (rows={1}) with nothing to measure. Reading scrollHeight here laid out the
    // whole chat in the frame it opened (spec 30 §3, running-chat performance).
    if (!text) {
      el.style.height = ''
      el.style.overflowY = 'hidden'
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden'
  }, [text])

  const inUse = focused || Boolean(text || files.items.length || references.length || skill) || adding || optionsOpen || picking
  const resting = narrow && !inUse

  // A message can be just files: a pasted screenshot, a document to look at.
  const canSend = Boolean(text.trim() || (filesOnly && files.readyIds.length)) && !running && !disabled && !files.uploading

  const send = () => {
    if (!canSend) return
    const sent = { text, files: files.items, references, skill }
    const result = onSend(text.trim(), files.readyIds, references.map((r) => r.id), chosen?.id ?? null)
    setText('')
    files.clear()
    setReferences([])
    if (skill) {
      setSkill(null)
      onSkillChange?.(null)
    }
    // Sending failed (the page shows why): put the message back, unless something new
    // was typed meanwhile.
    void result?.catch(() => {
      setText((now) => now || sent.text)
      files.restore(sent.files)
      setReferences((now) => (now.length ? now : sent.references))
      if (sent.skill) {
        setSkill((now) => now ?? sent.skill)
        onSkillChange?.(sent.skill)
      }
    })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menuOpen && !e.nativeEvent.isComposing) {
      const count = entries.length
      if (e.key === 'ArrowDown' && count) {
        e.preventDefault()
        setActive((active + 1) % count)
        return
      }
      if (e.key === 'ArrowUp' && count) {
        e.preventDefault()
        setActive((active - 1 + count) % count)
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && count) {
        e.preventDefault()
        chooseEntry(entries[Math.min(active, count - 1)])
        return
      }
      // A command never goes out as a message, even when nothing matches what follows it.
      if (e.key === 'Enter' && !e.shiftKey && typedCommandLine) {
        e.preventDefault()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (carried) {
          setText(carried)
          setCarried('')
        } else setDismissed(text)
        return
      }
    }
    // Backspace in an empty box takes the chosen skill off again.
    if (e.key === 'Backspace' && skill && !text && e.currentTarget.selectionStart === 0) {
      e.preventDefault()
      chooseSkill(null)
      return
    }
    // Enter sends, Shift+Enter adds a line (not on touch screens). Ignore Enter while an IME is composing.
    if (matchesShortcut(SHORTCUTS['chat.send'], e) && !touch && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  // Pasted files are attached: in the message box, and anywhere else on the page that
  // isn't a text field of its own (a paste in a dialog stays with the dialog).
  const addFiles = files.add
  useEffect(() => {
    if (disabled) return
    const onPaste = (e: ClipboardEvent) => {
      const inBox = e.target === textRef.current
      if (!inBox && (isTextField(e.target) || document.querySelector('[role="dialog"], [role="alertdialog"]'))) return
      const pasted = pastedFiles(e.clipboardData)
      if (!pasted.length) return
      e.preventDefault()
      addFiles(pasted)
      if (!inBox) textRef.current?.focus()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [disabled, addFiles])

  // Chrome on Android can skip the files in the paste event and hand an image from the
  // keyboard's clipboard to the box as an input instead ("insertFromPaste" with the
  // image in `dataTransfer`). A paste handled above never gets here.
  useEffect(() => {
    const box = textRef.current
    if (disabled || !box) return
    const onBeforeInput = (e: InputEvent) => {
      if (e.inputType !== 'insertFromPaste') return
      const pasted = pastedFiles(e.dataTransfer)
      if (!pasted.length) return
      e.preventDefault()
      addFiles(pasted)
    }
    box.addEventListener('beforeinput', onBeforeInput)
    return () => box.removeEventListener('beforeinput', onBeforeInput)
  }, [disabled, addFiles])

  // Where the browser offers no "Paste" for an image (a text box in Chrome on Android),
  // the + menu reads it from the clipboard.
  const pasteImage = async () => {
    try {
      const images = await clipboardImages()
      if (images.length) addFiles(images)
      else toast({ message: t('There is no image on the clipboard.') })
    } catch {
      toast({ message: t("The browser didn't allow reading the clipboard.") })
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer.files.length) files.add(e.dataTransfer.files)
  }

  return (
    <div
      ref={rootRef}
      // Where the message box is, for plugins (layout.get anchors.composer; no content).
      data-plugin-anchor="composer"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && !pressedInside.current) setFocused(false)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cn(MESSAGE_BOX, dragging ? 'border-accent bg-accent-soft' : MESSAGE_BOX_BORDER)}
    >
      {references.length > 0 && (
        <div className="flex flex-wrap gap-2 px-2 pb-1 pt-2">
          {references.map((r) => (
            <ReferenceChip key={r.id} chat={r} onRemove={() => setReferences(references.filter((x) => x.id !== r.id))} />
          ))}
        </div>
      )}
      {files.items.length > 0 && (
        <div className="flex flex-wrap gap-2 px-2 pb-1 pt-2">
          {files.items.map((f) => (
            <AttachmentChip
              key={f.key}
              name={f.name}
              size={f.size}
              kind={f.uploaded?.kind}
              imageUrl={f.previewUrl}
              status={f.status}
              error={f.error}
              onRemove={() => files.remove(f.key)}
            />
          ))}
        </div>
      )}
      {menuOpen && (
        <div ref={menuRef} data-placement={placement.below ? 'below' : 'above'}
          className={cn('pop absolute inset-x-0 z-30 overflow-hidden rounded-card border border-border bg-card shadow-float',
            placement.below ? 'top-full mt-2' : 'bottom-full mb-2')}>
          <div className="flex items-center justify-between px-3 pb-1 pt-2.5 text-xs font-medium uppercase tracking-wide text-subtle">
            {typedCommandLine ? `/${typedCommandLine.spec.name}` : available.length ? t('Commands and skills') : t('Skills')}
            <span className="hidden normal-case tracking-normal md:inline">{t('↑↓ to choose · Enter to use · Esc to close')}</span>
          </div>
          <div ref={listRef} id={menuId} role="listbox" aria-label={available.length ? t('Commands and skills') : t('Skills')} className="overflow-y-auto p-1.5 pt-0"
            style={{ maxHeight: placement.listMax }}>
            {entries.map((entry, i) => {
              const first = entries.findIndex((x) => (x.kind === 'skill') === (entry.kind === 'skill'))
              const heading = available.length > 0 && !typedCommandLine && i === first
                ? (entry.kind === 'skill' ? t('Skills') : t('Commands')) : null
              return (
                <Fragment key={entry.kind === 'skill' ? `s:${entry.skill.id}` : entry.kind === 'option' ? `o:${entry.option.value}` : `c:${entry.spec.name}`}>
                  {heading && <div className="px-2.5 pb-0.5 pt-1.5 text-xs font-medium text-subtle" aria-hidden>{heading}</div>}
                  <div id={`${menuId}-${i}`} role="option" aria-selected={i === active}
                    onMouseDown={(e) => e.preventDefault()} // keep the focus in the text box
                    onMouseEnter={() => setActive(i)}
                    onClick={() => chooseEntry(entry)}
                    className={cn('flex cursor-pointer items-center gap-3 rounded-control px-2.5 py-2 pointer-coarse:py-2.5',
                      i === active ? 'bg-surface-hover' : '')}>
                    {entry.kind === 'skill' ? (
                      <>
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                          <SkillIcon name={entry.skill.icon} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-base font-medium">{entry.skill.name}</span>
                            <span className="font-mono text-xs text-subtle">/{entry.skill.command ?? entry.skill.slug}</span>
                          </div>
                          <div className="truncate text-sm text-muted">{entry.skill.hint || entry.skill.description}</div>
                        </div>
                      </>
                    ) : entry.kind === 'option' ? (
                      <div className="flex min-w-0 flex-1 items-baseline gap-2">
                        <span className="truncate text-base font-medium">{entry.option.label}</span>
                        {entry.option.detail && <span className="shrink-0 text-xs text-subtle">{entry.option.detail}</span>}
                      </div>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          <span className="font-mono text-sm font-medium">/{entry.spec.name}</span>
                          {entry.spec.placeholder && entry.kind === 'command' && (
                            <span className="font-mono text-xs text-subtle">‹{t(entry.spec.placeholder)}›</span>
                          )}
                          {entry.spec.rereads && <span className="shrink-0 rounded-full bg-surface-2 px-1.5 text-xs text-muted">{t('re-reads this chat')}</span>}
                        </div>
                        <div className="truncate text-sm text-muted">
                          {entry.kind === 'run' && entry.arg.trim() ? `${t(entry.spec.hint)}: ${entry.arg.trim()}` : t(entry.spec.hint)}
                        </div>
                      </div>
                    )}
                  </div>
                </Fragment>
              )
            })}
            {entries.length === 0 && (
              <p className="px-2.5 py-2 text-sm text-muted">
                {typedCommandLine ? t('Nothing matches “{query}”.', { query: typedCommandLine.arg }) : t('No skill matches “/{query}”.', { query: query ?? '' })}
              </p>
            )}
          </div>
          <Link to="/settings/skills" onMouseDown={(e) => e.preventDefault()}
            className="flex items-center gap-2 border-t border-border px-4 py-2 text-sm text-muted press-row hover:text-text">
            <Settings2 className="h-3.5 w-3.5" /> {t('Manage skills')}
          </Link>
        </div>
      )}
      {/* At rest the text sits on the line of the buttons, between "+" and the microphone
          (pulled down over the empty middle of that row); in use it slides up to its own line. */}
      <div className={cn('flex items-start', narrow && 'pointer-events-none relative z-10 transition-[margin,padding] duration-(--motion-base) ease-out motion-reduce:transition-none',
        resting && '-mb-10 pl-11 pr-[5.5rem]')}>
        {chosen && (
          <button type="button" onClick={() => chooseSkill(null, text)} title={t('Remove the skill (or Backspace in an empty box)')}
            aria-label={t('Skill: {name}. Remove it', { name: chosen.name })}
            className="group/skill ml-1.5 mt-1.5 flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-accent-soft pl-2 pr-2.5 text-sm font-medium text-accent hover:bg-accent/15">
            <span className="relative flex h-4 w-4 items-center justify-center">
              <SkillIcon name={chosen.icon} className="transition-opacity group-hover/skill:opacity-0" />
              <X className="absolute h-3.5 w-3.5 opacity-0 transition-opacity group-hover/skill:opacity-100" aria-hidden />
            </span>
            {chosen.name}
          </button>
        )}
        <textarea
          ref={textRef}
          data-dictation="chat"
          rows={1}
          autoFocus={autoFocus && !touch}
          value={text}
          disabled={disabled}
          placeholder={
            dragging ? t('Drop files to attach')
              : chosen ? (chosen.hint || chosen.description)
                : (placeholder ?? (slashSkills.length && !resting ? t('Message the assistant… (/ for skills)') : t('Message the assistant…')))
          }
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          role={menuOpen ? 'combobox' : undefined}
          aria-expanded={menuOpen ? true : undefined}
          aria-controls={menuOpen ? menuId : undefined}
          aria-activedescendant={menuOpen && entries.length ? `${menuId}-${Math.min(active, entries.length - 1)}` : undefined}
          className={cn(MESSAGE_TEXT, 'pointer-events-auto',
            resting && 'placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap')}
        />
      </div>
      <div className={cn('flex items-center justify-between gap-1 pl-1 md:gap-2', narrow && 'h-10')}>
        <div className="flex min-w-0 items-center gap-1">
          {/* One "+" for what can be added to a message: files, another chat, a skill. */}
          <Popover.Root open={adding} onOpenChange={setAdding}>
            <Popover.Trigger asChild>
              <button type="button" aria-label={t('Add to the message')} title={t('Attach files, reference a chat or use a skill')} disabled={disabled}
                className={cn('press flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 hover:bg-surface-hover disabled:opacity-40 pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target',
                  skill ? 'text-accent' : 'text-text')}>
                <Plus className={cn('h-4 w-4 transition-transform', adding && 'rotate-45')} />
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="top" align="start" sideOffset={8} collisionPadding={12}
                // Closing gives the focus back to the text box, not to the "+".
                onCloseAutoFocus={(e) => { e.preventDefault(); textRef.current?.focus() }}
                className="pop z-50 w-64 rounded-card border border-border bg-card p-1.5 shadow-float">
                <button type="button" className={ADD_ITEM} disabled={files.items.length >= MAX_ATTACHMENTS}
                  onClick={() => { setAdding(false); fileRef.current?.click() }}>
                  <Paperclip className="h-4 w-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">{t('Attach files')}<span className="block text-xs font-normal text-muted">{t('Or drop or paste them')}</span></span>
                </button>
                <button type="button" className={ADD_ITEM} disabled={files.items.length >= MAX_ATTACHMENTS}
                  onClick={() => { setAdding(false); setPickingSketch(true) }}>
                  <PenLine className="h-4 w-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">{t('Sketch…')}<span className="block text-xs font-normal text-muted">{t('A drawing from Documents, as an image')}</span></span>
                </button>
                {touch && canReadClipboard() && (
                  <button type="button" className={ADD_ITEM} disabled={files.items.length >= MAX_ATTACHMENTS}
                    onClick={() => { setAdding(false); void pasteImage() }}>
                    <ClipboardPaste className="h-4 w-4 shrink-0 text-muted" />
                    <span className="min-w-0 flex-1">{t('Paste an image')}<span className="block text-xs font-normal text-muted">{t('From the clipboard')}</span></span>
                  </button>
                )}
                <button type="button" className={ADD_ITEM} disabled={references.length >= MAX_REFERENCES}
                  onClick={() => { setAdding(false); setPicking(true) }}>
                  <MessagesSquare className="h-4 w-4 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">{t('Reference a chat')}<span className="block text-xs font-normal text-muted">{t('Another chat as context')}</span></span>
                </button>
                {slashSkills.length > 0 && (
                  <button type="button" className={ADD_ITEM}
                    onClick={() => {
                      setAdding(false)
                      if (skill) chooseSkill(null, text)
                      else if (!menuOpen) {
                        setCarried(text)
                        setText('/')
                        setDismissed(null)
                        textRef.current?.focus()
                      }
                    }}>
                    <SquareSlash className={cn('h-4 w-4 shrink-0', skill ? 'text-accent' : 'text-muted')} />
                    <span className="min-w-0 flex-1">{skill ? t('Remove the skill') : t('Use a skill')}<span className="block text-xs font-normal text-muted">{t('Or type / at the start')}</span></span>
                  </button>
                )}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) files.add(e.target.files)
              e.target.value = ''
            }}
          />
          {narrow && controls?.sheet ? (
            // Out of the way while the box rests (the text is on this line then).
            <div inert={resting} className={cn('flex min-w-0 items-center gap-1 transition-[opacity,translate] duration-(--motion-base) ease-out motion-reduce:transition-none',
              resting && 'translate-y-1.5 opacity-0')}>
              {controls.mode}
              <button type="button" aria-label={t('Model and options')} title={t('Model and options')} aria-haspopup="dialog" aria-expanded={optionsOpen}
                onClick={() => setOptionsOpen(true)}
                className="press flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-full bg-surface-2 px-3 text-sm font-medium text-text transition-colors hover:bg-surface-hover pointer-coarse:h-9 pointer-coarse:min-w-9">
                {controls.summary && width >= TIGHT ? <span className="min-w-0 truncate">{controls.summary}</span> : <SlidersHorizontal className="h-4 w-4 shrink-0" />}
                {controls.summary && controls.detail && width >= ROOMY && <span className="shrink-0 font-normal text-muted">{controls.detail}</span>}
              </button>
              {controls.sheet({ open: optionsOpen, onOpenChange: setOptionsOpen })}
            </div>
          ) : (
            <>
              {controls?.mode}
              {/* The agent's own controls first, next to the mode switch they belong to. */}
              {[...options.filter((o) => o.agent), ...options.filter((o) => !o.agent)].map((o) => <Fragment key={o.key}>{o.node}</Fragment>)}
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DictationButton target={textRef} disabled={disabled} />
          {running ? (
            <button
              type="button"
              onClick={onStop}
              aria-label={t('Stop')}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-text text-bg transition-opacity hover:opacity-85 pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <SendButton label={t('Send')} onClick={send} disabled={!canSend} />
          )}
        </div>
      </div>
      <Lingering value={pickingSketch}>
        {() => (
          <Suspense fallback={null}>
            <SketchPickerDialog onClose={() => setPickingSketch(false)}
              onPick={(sketch) => files.addMade(`${sketch.title}.png`, () => sketchForChat(sketch.id, queryClient))} />
          </Suspense>
        )}
      </Lingering>
      <Lingering value={picking}>
        {() => (
          <ChatPickerDialog
            exclude={[...(conversationId ? [conversationId] : []), ...references.map((r) => r.id)]}
            onPick={(chat) => setReferences([...references, chat])}
            onClose={() => setPicking(false)}
          />
        )}
      </Lingering>
    </div>
  )
}
