import { lazy, Suspense, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, Fragment, type DragEvent, type KeyboardEvent } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Settings2, SlidersHorizontal, Square, X } from 'lucide-react'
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
import { COMMANDS, type CommandSpec, commandOf, matchCommands, matchOptions } from '../commands'
import { LIST_MAX, type MenuPlacement, placeMenu, visibleArea } from '../menuPlacement'
import { canReadClipboard, clipboardImages, isTextField, pastedFiles } from '../pastedFiles'
import { MAX_ATTACHMENTS, useAttachments } from '../useAttachments'
import { AddMenu } from './AddMenu'
import { AttachmentChip } from './AttachmentChip'
import { type ComposerProps, type MenuEntry, NARROW, ROOMY, TIGHT, useWidth } from './composerTypes'
import { type ChatRef, ChatPickerDialog, MAX_REFERENCES, ReferenceChip } from './ChatReference'

// Opened now and then: loaded when first opened, with the sketch renderer it needs.
const SketchPickerDialog = lazy(() =>
  import('@/features/sketch/SketchPickerDialog').then((m) => ({ default: m.SketchPickerDialog })),
)
const sketchForChat = (...args: Parameters<typeof import('@/features/sketch/ensurePreview').sketchForChat>) =>
  import('@/features/sketch/ensurePreview').then((m) => m.sketchForChat(...args))

export type { ComposerControl, ComposerControls, ComposerHandle } from './composerTypes'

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
  const [advanced, setAdvanced] = useState(false)
  const extra = options.filter((option) => option.key === 'reasoning' || option.key === 'profile')
  const compact = !narrow && Boolean(controls?.sheet) && extra.length > 0
  const inline = compact ? options.filter((option) => !extra.includes(option)) : options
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
                : (placeholder ?? (slashSkills.length && !resting && (width === null || width >= TIGHT) ? t('Message the assistant… (/ for skills)') : t('Message the assistant…')))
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
      {compact && advanced && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-2 py-1">
          {extra.map((option) => <Fragment key={option.key}>{option.node}</Fragment>)}
        </div>
      )}
      <div className={cn('flex items-center justify-between gap-1 pl-1 md:gap-2', narrow && 'h-10')}>
        <div className="flex min-w-0 items-center gap-1">
          {/* One "+" for what can be added to a message: files, another chat, a skill. */}
          <AddMenu open={adding} onOpenChange={setAdding} disabled={disabled} skill={!!skill} textRef={textRef}
            full={files.items.length >= MAX_ATTACHMENTS} referencesFull={references.length >= MAX_REFERENCES}
            canPaste={touch && canReadClipboard()} offersSkills={slashSkills.length > 0}
            onAttach={() => fileRef.current?.click()} onSketch={() => setPickingSketch(true)}
            onPasteImage={() => void pasteImage()} onReference={() => setPicking(true)}
            onSkill={() => {
              if (skill) chooseSkill(null, text)
              else if (!menuOpen) {
                setCarried(text)
                setText('/')
                setDismissed(null)
                textRef.current?.focus()
              }
            }} />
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
              {[...inline.filter((o) => o.agent), ...inline.filter((o) => !o.agent)].map((o) => <Fragment key={o.key}>{o.node}</Fragment>)}
              {compact && (
                <button type="button" aria-expanded={advanced} title={t('Chat options')} aria-label={t('Chat options')}
                  onClick={() => setAdvanced((value) => !value)}
                  className="press grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-hover aria-expanded:bg-accent-soft aria-expanded:text-accent">
                  <SlidersHorizontal className="h-4 w-4" />
                </button>
              )}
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
