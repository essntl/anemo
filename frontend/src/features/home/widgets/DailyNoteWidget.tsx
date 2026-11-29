import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Reorder, useDragControls } from 'motion/react'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, GripVertical, NotebookPen, Trash2, X } from 'lucide-react'
import { ActionMenu, type MenuAction } from '@/components/ui/ActionMenu'
import { useCurrentProject } from '@/app/projectStore'
import { useToday } from '@/hooks/useNow'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { addNote, editNote, moveNote, type Note, type NoteChange, parseNotes, removeNote, reorderNotes, shiftDay, shortDay, toggleNote } from '../dailyNote'
import type { WidgetLayout } from '../layout'
import { dailyNoteKey, useDailyNote } from '../useDailyNote'
import { ROWS } from './rows'
import { QuickAdd, WidgetHeader } from './parts'

const ROW_PX = 36
/** Phones: how long a finger rests on a note before it can be dragged (or, let go, opens its menu). */
export const LONG_PRESS_MS = 250
/** How far the finger may move meanwhile: further is a scroll, not a press. */
export const PRESS_TOLERANCE_PX = 8

/**
 * Daily note: today's important short notes, one line each. Enter adds one; they can
 * be ticked off, edited in place, dragged (or moved with the arrow keys on their grip)
 * and deleted. The arrows step through earlier days. Kept as the document
 * documents/daily/<date>.md (in a project's folder when a project is chosen).
 *
 * On a phone it is one "Add a note…" line under the title: the day is a small button
 * beside the title that opens the arrows, and there is no empty-state sentence under
 * the field. A note there is just its box and text (see NoteRow for moving and deleting).
 */
export function DailyNoteWidget({ item, phone = false }: { item: WidgetLayout; phone?: boolean }) {
  const qc = useQueryClient()
  const project = useCurrentProject()
  const projectId = project?.id ?? null
  const [day, setDay] = useState<string>('today')
  const { note, content, ready, isError, error, apply } = useDailyNote(day, projectId)
  const notes = parseNotes(content)
  const today = note?.today
  const shownDay = note?.date
  const isToday = day === 'today' || (!!today && shownDay === today)
  // Phones: the arrows show once the day beside the title is tapped.
  const [daysOpen, setDaysOpen] = useState(false)
  const dayLabel = !shownDay ? ' ' : isToday ? t('Today, {day}', { day: shortDay(shownDay) }) : shortDay(shownDay)

  // A new day (at midnight, or the next morning): "today" is another note.
  const localDay = useToday()
  const firstDay = useRef(localDay)
  useEffect(() => {
    if (localDay !== firstDay.current) {
      firstDay.current = localDay
      void qc.invalidateQueries({ queryKey: dailyNoteKey('today', projectId) })
    }
  }, [localDay, qc, projectId])

  const go = (by: number) => {
    if (!shownDay || !today) return
    const next = shiftDay(shownDay, by)
    setDay(next >= today ? 'today' : next)
  }

  const doc = note?.document
  const rows = ROWS[item.h] + (item.h === 1 ? 0 : 1)
  return (
    <>
      <WidgetHeader title={t('Daily note')} icon={<NotebookPen />} to={doc ? `/documents/${doc.id}` : '/documents'}>
        {phone && (
          <button type="button" aria-expanded={daysOpen} onClick={() => setDaysOpen((x) => !x)} title={t('Other days')}
            className="flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-sm font-medium text-muted hover:bg-surface-hover hover:text-text">
            {/* The date is in the page's title already. */}
            {isToday ? t('Today') : dayLabel}
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform motion-reduce:transition-none', daysOpen && 'rotate-180')} aria-hidden />
          </button>
        )}
      </WidgetHeader>
      <div className="flex min-h-0 flex-1 flex-col px-2 pb-3">
        {(!phone || daysOpen) && <div className="mb-1.5 flex items-center gap-1 px-2" role="group" aria-label={t('Day')}>
          <NavButton label={t('Previous day')} disabled={!ready} onClick={() => go(-1)}><ChevronLeft className="h-4 w-4" /></NavButton>
          <span className="min-w-0 flex-1 truncate text-center text-sm font-medium text-muted" aria-live="polite" data-testid="daily-note-day">
            {dayLabel}
          </span>
          {!isToday && (
            <button type="button" onClick={() => setDay('today')}
              className="h-7 rounded-full px-2.5 text-xs font-medium text-accent hover:bg-surface-hover pointer-coarse:h-9">
              {t('Today')}
            </button>
          )}
          <NavButton label={t('Next day')} disabled={!ready || isToday} onClick={() => go(1)}><ChevronRight className="h-4 w-4" /></NavButton>
        </div>}
        <div className="px-2">
          <QuickAdd placeholder={phone ? t('Add a note…') : isToday ? t('Add a note for today') : t('Add a note for this day')}
            onAdd={(text) => note && apply(addNote(text, note.heading))} busy={!ready} />
        </div>
        {isError && <p className="px-2 py-2 text-sm text-error">{t('The note could not be loaded.')}</p>}
        {error && <p role="alert" className="px-2 py-1 text-sm text-error">{t('Not saved: {error}', { error })}</p>}
        {ready && notes.length === 0 && !phone && (
          <p className="px-2 py-3 text-center text-sm text-muted">
            {isToday ? t('Nothing noted yet. Jot down what must not slip today.') : t('No notes on this day.')}
          </p>
        )}
        {notes.length > 0 && <NoteList notes={notes} apply={apply} maxHeight={rows * ROW_PX} phone={phone} />}
      </div>
    </>
  )
}

function NavButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-hover hover:text-text disabled:pointer-events-none disabled:opacity-40 pointer-coarse:h-9 pointer-coarse:w-9 relative touch-target">
      {children}
    </button>
  )
}

export function NoteList({ notes, apply, maxHeight, phone = false }: { notes: Note[]; apply: (change: NoteChange) => void; maxHeight: number; phone?: boolean }) {
  // While dragging, the order shown; saved when the note is let go.
  const [order, setOrder] = useState<number[] | null>(null)
  const shown = order && order.length === notes.length ? order : notes.map((n) => n.index)
  const finishDrag = () => {
    if (order && order.some((n, i) => n !== i)) apply(reorderNotes(order))
    setOrder(null)
  }
  // Keys follow the note, not its position, so a moved note keeps its focus.
  const seen = new Map<string, number>()
  const keys = notes.map((n) => {
    const nth = (seen.get(n.text) ?? 0) + 1
    seen.set(n.text, nth)
    return `${n.text}#${nth}`
  })
  return (
    <Reorder.Group axis="y" values={shown} onReorder={setOrder} aria-label={t('Notes')}
      className="flex flex-col overflow-y-auto overscroll-contain" style={{ maxHeight }}>
      {shown.map((index, position) => (
        <NoteRow key={keys[index]} note={notes[index]} position={position} count={notes.length}
          apply={apply} onDragEnd={finishDrag} phone={phone} />
      ))}
    </Reorder.Group>
  )
}

/**
 * One note. Wider screens: a grip to drag it (or move it with the arrow keys) and × to
 * delete it, shown on hover. Phones show just the box and the text:
 *  - long-press the note (LONG_PRESS_MS) and drag to move it;
 *  - long-press and let go for its menu: move up, move down, delete;
 *  - the same menu has a "⋯" button that is hidden until it has the keyboard focus, for
 *    keyboards and screen readers.
 */
function NoteRow({ note, position, count, apply, onDragEnd, phone = false }: {
  note: Note
  position: number
  count: number
  apply: (change: NoteChange) => void
  onDragEnd: () => void
  phone?: boolean
}) {
  const controls = useDragControls()
  const [editing, setEditing] = useState(false)
  const cancelled = useRef(false)
  const rowRef = useRef<HTMLLIElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [lifted, setLifted] = useState(false)
  // A press on a phone: where it started, and whether it has become a long press.
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout>; held: boolean; moved: boolean } | null>(null)
  // The click that ends a long press must not also tick or edit the note.
  const swallowClick = useRef(false)

  // While a long press holds the note, the finger drags it instead of scrolling the page.
  useEffect(() => {
    const row = rowRef.current
    if (!phone || !row) return
    const hold = (e: TouchEvent) => {
      if (press.current?.held) e.preventDefault()
    }
    row.addEventListener('touchmove', hold, { passive: false })
    return () => row.removeEventListener('touchmove', hold)
  }, [phone])
  useEffect(() => () => {
    if (press.current) clearTimeout(press.current.timer)
  }, [])

  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer)
    press.current = null
    setLifted(false)
  }

  function onPressStart(e: ReactPointerEvent<HTMLLIElement>) {
    if (!phone || editing || e.button !== 0 || (e.target as HTMLElement).closest('[role="checkbox"]')) return
    const start = e.nativeEvent
    endPress()
    const current = {
      x: e.clientX,
      y: e.clientY,
      held: false,
      moved: false,
      timer: setTimeout(() => {
        current.held = true
        swallowClick.current = true
        setLifted(true)
        controls.start(start)
      }, LONG_PRESS_MS),
    }
    press.current = current
  }

  function onPressMove(e: ReactPointerEvent<HTMLLIElement>) {
    const p = press.current
    if (!p || Math.hypot(e.clientX - p.x, e.clientY - p.y) <= PRESS_TOLERANCE_PX) return
    if (p.held) p.moved = true
    else endPress() // moved before the press was long: a scroll
  }

  function onPressEnd() {
    const p = press.current
    // Held and let go where it was: the note's menu.
    if (p?.held && !p.moved) setMenuOpen(true)
    endPress()
    // Only the click that comes with this release is swallowed (it follows in the same task).
    if (p?.held) setTimeout(() => (swallowClick.current = false))
  }

  const move = (by: number) => {
    const change = moveNote(note.index, by, count)
    if (change) apply(change)
  }
  const actions: MenuAction[] = [
    ...(position > 0 ? [{ label: t('Move up'), icon: <ArrowUp />, onSelect: () => move(-1) }] : []),
    ...(position < count - 1 ? [{ label: t('Move down'), icon: <ArrowDown />, onSelect: () => move(1) }] : []),
    { label: t('Delete'), icon: <Trash2 />, danger: true, onSelect: () => apply(removeNote(note.index)) },
  ]

  const commit = (text: string) => {
    setEditing(false)
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    const t = text.trim()
    if (!t) apply(removeNote(note.index))
    else if (t !== note.text) apply(editNote(note.index, t))
  }

  function onGripKey(e: KeyboardEvent) {
    const by = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!by) return
    e.preventDefault()
    move(by)
  }

  return (
    <Reorder.Item ref={rowRef} value={note.index} dragListener={false} dragControls={controls} layout="position"
      onDragEnd={() => {
        onDragEnd()
        endPress()
      }}
      onPointerDown={onPressStart} onPointerMove={onPressMove} onPointerUp={onPressEnd} onPointerCancel={endPress}
      onContextMenu={phone ? (e) => e.preventDefault() : undefined}
      onClickCapture={(e) => {
        // Clicks in the menu (a portal) pass through here in React too: leave them alone.
        if (!swallowClick.current || !rowRef.current?.contains(e.target as Node)) return
        swallowClick.current = false
        e.preventDefault()
        e.stopPropagation()
      }}
      data-testid="daily-note" data-lifted={lifted || undefined}
      className={cn('group flex items-center gap-2 rounded-control bg-surface px-1 py-1 hover:bg-surface-hover',
        phone && 'select-none bg-transparent [-webkit-touch-callout:none]', lifted && 'relative z-10 bg-surface-hover shadow-float')}>
      {!phone && (
        <button type="button" aria-label={t('Move “{text}”', { text: note.text })} title={t('Drag, or use the arrow keys, to move')}
          aria-description={t('Note {position} of {count}. Up and down arrows move it.', { position: position + 1, count })}
          onPointerDown={(e) => controls.start(e)} onKeyDown={onGripKey}
          className="relative flex h-6 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-subtle opacity-0 touch-target hover:text-text focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      )}
      <button type="button" role="checkbox" aria-checked={note.done} aria-label={note.done ? t('Untick “{text}”', { text: note.text }) : t('Tick off “{text}”', { text: note.text })}
        onClick={() => apply(toggleNote(note.index, !note.done))}
        className={cn('flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border-2 transition-colors pointer-coarse:h-6 pointer-coarse:w-6 relative touch-target',
          note.done ? 'border-success bg-success text-white' : 'border-border-strong hover:border-accent')}>
        {note.done && <Check className="h-3 w-3" strokeWidth={3} />}
      </button>
      {editing ? (
        <input autoFocus defaultValue={note.text} aria-label={t('Edit “{text}”', { text: note.text })} maxLength={500}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancelled.current = true
              e.currentTarget.blur()
            }
          }}
          className="h-7 min-w-0 flex-1 rounded bg-surface-2 px-1.5 text-base focus:outline-none focus-visible:ring-2 focus-visible:ring-accent" />
      ) : (
        <button type="button" onClick={() => {
          cancelled.current = false
          setEditing(true)
        }} title={t('Edit')}
          className={cn('min-w-0 flex-1 truncate text-left pointer-coarse:min-h-11 text-base', phone && 'min-h-8', note.done && 'text-muted line-through')}>
          {note.text || <span className="text-subtle">{t('Empty note')}</span>}
        </button>
      )}
      {phone ? (
        // Long-press opens it; for a keyboard or a screen reader it is a "⋯" button, seen once focused.
        <span className="sr-only has-[:focus-visible]:not-sr-only">
          <ActionMenu actions={actions} open={menuOpen} onOpenChange={setMenuOpen}
            label={t('Actions for “{text}”', { text: note.text })} className="h-8 w-8" />
        </span>
      ) : (
        <button type="button" aria-label={t('Delete “{text}”', { text: note.text })} title={t('Delete')} onClick={() => apply(removeNote(note.index))}
          className="relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-subtle opacity-0 touch-target hover:bg-surface-2 hover:text-error focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </Reorder.Item>
  )
}
