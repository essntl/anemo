import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { m, useDragControls } from 'motion/react'
import { CalendarDays, ChevronDown, ChevronRight, EyeOff, FileText, GripVertical, KanbanSquare, MessagesSquare, Music, Plus, SquareTerminal, Workflow } from 'lucide-react'
import { Link } from 'react-router'
import { matchesShortcut, SHORTCUTS } from '@/features/shortcuts/registry'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { spring } from '@/lib/motion'
import { EmptyNoteContext, foldedNote } from './emptyWidget'
import { isPluginWidget, MAX_SPAN, type BuiltinWidgetId, type WidgetId, type WidgetLayout, WIDGETS, widgetName } from './layout'

// Written out in full so Tailwind finds them. Phones are always one column.
const COL_SPAN = ['', '', 'md:col-span-2', 'md:col-span-2 lg:col-span-3']
const ROW_SPAN = ['', '', 'md:row-span-2', 'md:row-span-3']

/** Daily focus widgets that stay expanded on a phone; secondary desktop widgets fold to calm 1-line links until tapped. */
const PHONE_PRIMARY = new Set<string>(['needs', 'daily_brief', 'today', 'running', 'continue', 'daily', 'upcoming', 'ask', 'tasks'])

/** The grid's current number of columns and gap, read from its style (follows breakpoints). */
function gridMetrics(grid: HTMLElement) {
  const style = getComputedStyle(grid)
  const cols = style.gridTemplateColumns.split(' ').filter(Boolean).length || 1
  const gap = parseFloat(style.columnGap) || 16
  const colWidth = (grid.clientWidth - gap * (cols - 1)) / cols
  return { cols, gap, colWidth }
}

/** Pause after a swap while widgets slide into place, so neighbours don't ping-pong. */
const SETTLE_MS = 280

export interface GridActions {
  move: (id: WidgetId, toIndex: number) => void
  resize: (id: WidgetId, w: number, h: number) => void
  setHidden: (id: WidgetId, hidden: boolean) => void
}

function WidgetFrame({ item, name, index, prevIndex, nextIndex, editing, phone, gridRef, actions, folded, report, adaptive, children }: {
  item: WidgetLayout
  name: string
  index: number
  /** Positions of the neighbouring visible widgets (arrow keys skip hidden ones). */
  prevIndex: number
  nextIndex: number
  editing: boolean
  phone: boolean
  gridRef: RefObject<HTMLDivElement | null>
  actions: GridActions
  adaptive: boolean
  folded: string | null
  report: (id: WidgetId, note: string | null) => void
  children: ReactNode
}) {
  const controls = useDragControls()
  const frameRef = useRef<HTMLDivElement>(null)
  const lastTarget = useRef<string | null>(null)
  const lastMove = useRef(0)
  const resize = useRef<{ x: number; y: number; w: number; h: number; cols: number; colStep: number; rowStep: number } | null>(null)
  const [lifted, setLifted] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const setEmptyNote = useCallback((note: string | null) => report(item.id, note), [report, item.id])
  // Content-driven cards reserve the full slot height only in the editor.
  const fitContent = ['today', 'daily', 'daily_brief', 'board'].includes(item.id) || (adaptive && item.id === 'focus')
  const compactSecondary = phone && !editing && !folded && !expanded && !PHONE_PRIMARY.has(item.id)

  function startResize(e: PointerEvent<HTMLDivElement>) {
    const grid = gridRef.current
    const frame = frameRef.current
    if (!grid || !frame) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const { cols, gap, colWidth } = gridMetrics(grid)
    const rect = frame.getBoundingClientRect()
    resize.current = { x: e.clientX, y: e.clientY, w: Math.min(item.w, cols), h: item.h, cols, colStep: colWidth + gap, rowStep: (rect.height + gap) / item.h }
    setResizing(true)
  }

  function onResizeMove(e: PointerEvent<HTMLDivElement>) {
    const r = resize.current
    if (!r) return
    const w = Math.max(1, Math.min(r.cols, r.w + Math.round((e.clientX - r.x) / r.colStep)))
    const h = Math.max(1, Math.min(MAX_SPAN, r.h + Math.round((e.clientY - r.y) / r.rowStep)))
    // On a narrower screen keep the saved (wider) width unless it was really changed.
    actions.resize(item.id, w === r.w ? item.w : w, h)
  }

  function endResize() {
    resize.current = null
    setResizing(false)
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!editing || e.target !== e.currentTarget) return
    const cols = gridRef.current ? gridMetrics(gridRef.current).cols : MAX_SPAN
    const w = Math.min(item.w, cols)
    const keys: Record<string, () => void> = matchesShortcut(SHORTCUTS['home.resize'], e)
      ? {
          ArrowRight: () => actions.resize(item.id, Math.min(cols, w + 1), item.h),
          ArrowLeft: () => actions.resize(item.id, w - 1, item.h),
          ArrowDown: () => actions.resize(item.id, item.w, item.h + 1),
          ArrowUp: () => actions.resize(item.id, item.w, item.h - 1),
        }
      : matchesShortcut(SHORTCUTS['home.move'], e)
        ? {
            ArrowRight: () => actions.move(item.id, nextIndex),
            ArrowDown: () => actions.move(item.id, nextIndex),
            ArrowLeft: () => actions.move(item.id, prevIndex),
            ArrowUp: () => actions.move(item.id, prevIndex),
          }
        : matchesShortcut(SHORTCUTS['home.hide'], e)
          ? { [e.key]: () => actions.setHidden(item.id, true) }
          : {}
    const run = keys[e.key]
    if (!run) return
    e.preventDefault()
    run()
    // Keep the focus on the widget after it moved.
    requestAnimationFrame(() => frameRef.current?.focus())
  }

  return (
    <m.div
      ref={frameRef}
      data-widget={item.id}
      data-index={index}
      data-span={folded ? 1 : item.w}
      data-shortcut={folded ? true : undefined}
      layout={editing ? 'position' : false}
      transition={spring.smooth}
      drag={editing}
      dragControls={controls}
      dragListener={false}
      dragSnapToOrigin
      dragMomentum={false}
      whileDrag={{ scale: 1.02, boxShadow: 'var(--shadow-float)' }}
      onDragStart={() => {
        lastTarget.current = null
        setLifted(true)
      }}
      onDrag={(e, info) => {
        const pe = e as globalThis.PointerEvent
        const x = typeof pe.clientX === 'number' ? pe.clientX : info.point.x - window.scrollX
        const y = typeof pe.clientY === 'number' ? pe.clientY : info.point.y - window.scrollY
        // Scroll the page when dragging near its top or bottom edge.
        const scroller = frameRef.current?.closest('main')
        if (y < 90) scroller?.scrollBy(0, -14)
        else if (y > window.innerHeight - 72) scroller?.scrollBy(0, 14)
        const target = document
          .elementsFromPoint(x, y)
          .map((n) => (n as HTMLElement).closest<HTMLElement>('[data-widget]'))
          .find((n) => n && n.dataset.widget !== item.id)
        const id = target?.dataset.widget ?? null
        // Swap once per widget entered, after the grid has settled.
        if (performance.now() - lastMove.current < SETTLE_MS) return
        if (id && id !== lastTarget.current) {
          const to = Number(target!.dataset.index)
          if (!Number.isNaN(to)) {
            actions.move(item.id, to)
            lastMove.current = performance.now()
          }
        }
        lastTarget.current = id
      }}
      onDragEnd={() => setTimeout(() => setLifted(false), 450)}
      onPointerDown={(e) => {
        if (!editing || e.button !== 0) return
        const t = e.target as HTMLElement
        if (t.closest('[data-no-drag]')) return
        // Touch drags start from the grip only, so the page still scrolls.
        if (e.pointerType !== 'mouse' && !t.closest('[data-grip]')) return
        controls.start(e)
      }}
      onKeyDown={onKeyDown}
      tabIndex={editing ? 0 : undefined}
      role={editing ? 'group' : undefined}
      aria-label={editing ? t('{name}, {w} by {h}. Arrow keys move it, Shift and arrows resize it.', { name, w: item.w, h: item.h }) : undefined}
      className={cn(
        'relative flex min-h-[9.5rem] min-w-0 flex-col rounded-card border border-border bg-card',
        // Phones: calm, lightly framed surfaces sized to their content.
        item.id === 'ask' && 'md:border-accent/25 md:bg-gradient-to-br md:from-accent-soft md:to-card',
        'max-md:min-h-0 max-md:rounded-2xl max-md:bg-card/95 max-md:shadow-none',
        COL_SPAN[item.w],
        folded ? 'min-h-0' : ROW_SPAN[item.h],
        !folded && item.h === 2 && (fitContent && !editing ? 'md:min-h-40' : 'md:min-h-[20rem]'),
        !folded && item.h === 3 && 'md:min-h-[30.5rem]',
        editing && 'cursor-grab select-none outline-2 outline-offset-2 outline-dashed active:cursor-grabbing focus-visible:outline-solid',
        editing && (lifted ? 'outline-transparent' : 'outline-border-strong focus-visible:outline-accent'),
        (lifted || resizing) && 'z-20',
      )}
    >
      {folded && <FoldedLine id={item.id} name={name} note={folded} />}
      {compactSecondary && <CompactLine id={item.id} name={name} onExpand={() => setExpanded(true)} />}
      <div inert={editing} className={cn('flex min-h-0 flex-1 flex-col', folded && 'hidden', compactSecondary && 'max-md:hidden')}>
        <EmptyNoteContext.Provider value={setEmptyNote}>{children}</EmptyNoteContext.Provider>
      </div>

      {editing && (
        <>
          <div className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-control border border-border bg-card p-0.5 shadow-soft">
            <span data-grip title={t('Drag to move')} aria-hidden
              className="flex h-7 w-7 cursor-grab touch-none items-center justify-center rounded-lg text-muted active:cursor-grabbing pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target">
              <GripVertical className="h-4 w-4" />
            </span>
            <button type="button" data-no-drag aria-label={t('Hide {name}', { name })} title={t('Hide')} onClick={() => actions.setHidden(item.id, true)}
              className="press flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-surface-hover hover:text-text pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target">
              <EyeOff className="h-4 w-4" />
            </button>
          </div>
          <span className="pointer-events-none absolute bottom-2 left-3 rounded-md bg-surface-2 px-1.5 py-0.5 text-xs font-semibold text-muted tabular-nums max-md:hidden">
            {item.w} × {item.h}
          </span>
          <div data-no-drag role="presentation" title={t('Drag to resize')}
            onPointerDown={startResize} onPointerMove={onResizeMove} onPointerUp={endResize} onPointerCancel={endResize}
            className="absolute bottom-0 right-0 z-10 flex h-7 w-7 cursor-nwse-resize touch-none items-center justify-center max-md:hidden">
            <svg viewBox="0 0 10 10" className={cn('h-3 w-3', resizing ? 'text-accent' : 'text-muted')} aria-hidden>
              <path d="M9 1 1 9M9 5 5 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </svg>
          </div>
        </>
      )}
    </m.div>
  )
}

const SHORTCUT_ICONS: Partial<Record<BuiltinWidgetId, typeof CalendarDays>> = { running: SquareTerminal, continue: MessagesSquare, documents: FileText, upcoming: CalendarDays, briefing: Workflow, music: Music, board: KanbanSquare }

function FoldedLine({ id, name, note }: { id: WidgetId; name: string; note: string }) {
  const Icon = isPluginWidget(id) ? undefined : SHORTCUT_ICONS[id]
  const body = (
    <>
      {Icon && <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-accent-soft text-accent" aria-hidden><Icon className="size-4" /></span>}
      <span className="flex min-w-0 flex-1 flex-col leading-tight md:gap-0.5">
        <span className="text-base font-semibold text-text max-md:leading-tight">{name}</span>
        <span className="text-sm text-muted max-md:leading-tight">{note}</span>
      </span>
    </>
  )
  const line = 'flex flex-1 items-center gap-2 px-3 py-2 lg:gap-3 md:py-4 lg:px-4'
  if (isPluginWidget(id)) return <div className={line} data-testid="folded-widget">{body}</div>
  return (
    <Link to={WIDGETS[id].path} data-testid="folded-widget" className={cn(line, 'rounded-2xl press-row')}>
      {body}
      <ChevronRight className="h-4 w-4 shrink-0 text-subtle" aria-hidden />
    </Link>
  )
}

/** A phone's calm one-line row for secondary desktop widgets: opens the dedicated page or expands inline. */
function CompactLine({ id, name, onExpand }: { id: WidgetId; name: string; onExpand: () => void }) {
  const to = isPluginWidget(id) ? null : WIDGETS[id].path
  return (
    <div data-testid="compact-widget" className="flex min-h-11 items-center gap-1 pl-3.5 pr-1.5 md:hidden">
      {to ? (
        <Link to={to} className="flex min-w-0 flex-1 items-center py-2.5 text-base font-medium text-text">
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </Link>
      ) : (
        <button type="button" onClick={onExpand} className="flex min-w-0 flex-1 items-center py-2.5 text-left text-base font-medium text-text">
          <span className="min-w-0 flex-1 truncate">{name}</span>
        </button>
      )}
      <button type="button" onClick={onExpand} aria-label={t('Open {title}', { title: name })} title={name}
        className="press flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-surface-hover hover:text-text">
        <ChevronDown className="h-4 w-4" aria-hidden />
      </button>
    </div>
  )
}

/**
 * The Home grid: one column on a phone, two on `md`, three on `lg` (a sideways tablet too). While `editing`,
 * widgets are dragged into place (mouse anywhere on them, touch by the grip),
 * resized from their corner, or moved and resized with the keyboard.
 */
export function WidgetGrid({ layout, editing, phone = false, shown, available = () => true, nameOf = (id) => widgetName(id), actions, render }: {
  layout: WidgetLayout[]
  /** The name of a widget (plugin widgets are named by their plugin). */
  nameOf?: (id: WidgetId) => string
  editing: boolean
  /** Phone layout: folds secondary desktop widgets to sleek one-line rows so Home stays calm. */
  phone?: boolean
  /** Widgets that have something to show (e.g. "Needs you" hides itself when empty). */
  shown: (item: WidgetLayout) => boolean
  /** Widgets of a page that is turned off are not offered at all, not even while editing. */
  available?: (item: WidgetLayout) => boolean
  actions: GridActions
  render: (item: WidgetLayout, adaptive: boolean) => ReactNode
}) {
  const gridRef = useRef<HTMLDivElement>(null)
  const hidden = layout.filter((w) => w.hidden && available(w))
  const visible = layout.flatMap((w, i) => (!w.hidden && available(w) && (editing || shown(w)) ? [i] : []))

  // Keep the same keyed frames mounted as data arrives. Empty shortcuts follow the
  // working cards in keyboard order, without changing the user's saved order.
  const [notes, setNotes] = useState<Partial<Record<WidgetId, string | null>>>({})
  const report = useCallback((id: WidgetId, note: string | null) => {
    setNotes((old) => (old[id] ?? null) === note ? old : { ...old, [id]: note })
  }, [])
  const folded = (id: WidgetId) => foldedNote(notes[id] ?? null, editing || (!phone && id === 'music'))
  const cards = visible.filter((i) => !folded(layout[i].id))
  const shortcuts = visible.filter((i) => folded(layout[i].id))
  const adaptive = shortcuts.length > 0 && !phone
  const compactAsk = cards.length <= 3 && cards.every((i) => layout[i].id === 'ask' || layout[i].w === 1)
  const order = adaptive ? [...cards, ...(cards.length ? [null] : []), ...shortcuts] : visible
  return (
    <>
      {editing && <AddWidgets hidden={hidden} nameOf={nameOf} onShow={(id) => actions.setHidden(id, false)} />}
      <div ref={gridRef} data-testid="widget-grid"
        className={cn('grid grid-cols-1 gap-2.5 md:gap-4 md:grid-cols-2 lg:grid-cols-3', adaptive && 'home-adaptive',
          adaptive && compactAsk && 'home-compact-ask', adaptive && shortcuts.length === 3 && 'home-three-shortcuts')}
        style={{ gridAutoRows: editing && !phone ? 'minmax(9.5rem,auto)' : undefined }}>
        {order.map((index, v) => {
          if (index === null) return <div key="break" aria-hidden className="basis-full" />
          const item = layout[index]
          return (
            <WidgetFrame key={item.id} item={item} name={nameOf(item.id)} folded={folded(item.id)} report={report} adaptive={adaptive} index={index} editing={editing} phone={phone} gridRef={gridRef} actions={actions}
              prevIndex={visible[Math.max(0, v - 1)]} nextIndex={visible[Math.min(visible.length - 1, v + 1)]}>
              {render(item, adaptive)}
            </WidgetFrame>
          )
        })}
      </div>
    </>
  )
}

/** While editing: the hidden widgets, to put back on the page. */
export function AddWidgets({ hidden, onShow, nameOf = (id) => widgetName(id) }: { hidden: WidgetLayout[]; onShow: (id: WidgetId) => void; nameOf?: (id: WidgetId) => string }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-card border border-dashed border-border-strong px-4 py-3" aria-label={t('Add a widget')} role="group">
      <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-muted">{t('Add a widget')}</span>
      {hidden.length === 0 ? (
        <span className="text-sm text-muted">{t('Every widget is on the page. Hide one with its eye button.')}</span>
      ) : (
        hidden.map((w) => (
          <button key={w.id} type="button" onClick={() => onShow(w.id)}
            className="press flex h-8 items-center gap-1 rounded-full bg-surface-2 px-3 text-sm font-medium hover:bg-surface-hover pointer-coarse:h-10">
            <Plus className="h-3.5 w-3.5" /> {nameOf(w.id)}
          </button>
        ))
      )}
    </div>
  )
}
