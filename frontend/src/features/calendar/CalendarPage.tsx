/**
 * Calendar: month, week, day and agenda views (FullCalendar). It shows events
 * (repeating ones already expanded by the server) and tasks on their due dates.
 * Click a day to add an event, click an entry to open it, drag to move it.
 *
 * On a phone it is laid out like a phone's calendar: the month is a grid of days with
 * dots and the chosen day's list under it, "Week" is three days, the agenda two weeks,
 * and "+" sits with the date controls.
 */
import { EmptyState } from '@/components/ui/EmptyState'
import { Dialog } from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Input'
import { PageHeader } from '@/components/ui/PageHeader'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DayCellContentArg, EventDropArg, EventInput, LocaleInput } from '@fullcalendar/core'
import ruLocale from '@fullcalendar/core/locales/ru'
import ukLocale from '@fullcalendar/core/locales/uk'
import dayGridPlugin from '@fullcalendar/daygrid'
import interactionPlugin, { type DateClickArg, type DropArg, type EventResizeDoneArg } from '@fullcalendar/interaction'
import listPlugin from '@fullcalendar/list'
import FullCalendar from '@fullcalendar/react'
import timeGridPlugin from '@fullcalendar/timegrid'
import { useSearchParams } from 'react-router'
import { CalendarDays, CalendarRange, CheckSquare, ChevronLeft, ChevronRight, Plus, Trash2 } from 'lucide-react'
import { CalendarsDialog } from './components/CalendarsDialog'
import { ItemTrashDialog } from '@/features/trash/ItemTrashDialog'
import { errorMessage } from '@/api/client'
import { inScope, useScope } from '@/app/projectStore'
import { shortTitle } from './title'
import { Button } from '@/components/ui/Button'
import { type Task, useProjects, useTasks, useTasksDue, useUpdateTask } from '@/features/tasks/api'
import { TaskDialog } from '@/features/tasks/components/TaskDialog'
import { addDays, dayOf, today } from '@/features/tasks/dates'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/cn'
import { currentLocale, dateLocale, type Locale, msg, t } from '@/lib/i18n'
import { browserTimeZone, type CalendarEvent, type Occurrence, useChangeOccurrence, useEvent, useOccurrencesIn, useSaveEvent } from './api'
import { DayList } from './components/DayList'
import { MiniMonth } from './components/MiniMonth'
import { UnscheduledTasks } from './components/UnscheduledTasks'
import { colorOf, daysOf } from './entries'
import { EventDialog, type NewEventDefaults, StoredEventDialog } from './components/EventDialog'
import { linkedEventDay } from './linkedEvent'
import { MissingEventNotice } from './components/MissingEventNotice'
import { useStoredState } from '@/hooks/useStoredState'
import { showsSource } from './subscribed'
import { SyncedEventContent } from './components/SyncedEventContent'
import { onSourceLink } from '@/features/provenance/labels'
import { Lingering } from '@/components/ui/Lingering'
import { type CalendarView, defaultView, PORTRAIT_TABLET_QUERY } from './defaultView'
import { dateMotion, moveCalendar } from './viewMotion'
import { Segmented } from '@/components/ui/Segmented'
import { useQueryClient } from '@tanstack/react-query'
import { occurrencesQuery } from './api'
import { tasksDueQuery } from '@/features/tasks/api'

type View = CalendarView
/** The FullCalendar view behind each choice; a phone has no room for seven time columns. */
const FC_VIEW: Record<View, { desktop: string; phone: string }> = {
  month: { desktop: 'dayGridMonth', phone: 'dayGridMonth' },
  week: { desktop: 'timeGridWeek', phone: 'timeGridThreeDay' },
  day: { desktop: 'timeGridDay', phone: 'timeGridDay' },
  agenda: { desktop: 'listWeek', phone: 'listTwoWeeks' },
}
const VIEW_LABEL: Record<View, { desktop: string; phone: string }> = {
  month: { desktop: msg('Month'), phone: msg('Month') },
  week: { desktop: msg('Week'), phone: msg('3 days') },
  day: { desktop: msg('Day'), phone: msg('Day') },
  agenda: { desktop: msg('Agenda'), phone: msg('Agenda') },
}
/** FullCalendar's own texts and date formats in the app's language; English keeps the browser's formats. */
const FC_LOCALE: Partial<Record<Locale, LocaleInput>> = { uk: ukLocale, ru: ruLocale }
const CUSTOM_VIEWS = {
  timeGridThreeDay: { type: 'timeGrid', duration: { days: 3 } },
  listTwoWeeks: { type: 'list', duration: { weeks: 2 } },
}
const TIME_FORMAT = { hour: '2-digit', minute: '2-digit', hour12: false } as const
const HOUR_FORMAT = { hour: '2-digit', hour12: false } as const

type Open =
  | { kind: 'event'; occurrence: Occurrence | null; defaults?: NewEventDefaults }
  // An event opened by its link (/calendar?event=<id>): the stored event, a series as a whole.
  | { kind: 'stored'; event: CalendarEvent }
  | { kind: 'task'; task: Task | null }
  | null

function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && addDays(day, 0) === day
}

export function CalendarPage() {
  const calendar = useRef<FullCalendar>(null)
  // /calendar?date=2026-10-10 starts on that day; /calendar?event=<id> (an event's link, e.g.
  // from search or a document) goes to the event's day and opens it.
  const [params, setParams] = useSearchParams()
  const requestedDay = params.get('date') ?? ''
  const startDate = validDay(requestedDay) ? requestedDay : undefined
  const desktop = useMediaQuery(DESKTOP)
  const device = desktop ? 'desktop' : 'phone'
  const portraitTablet = useMediaQuery(PORTRAIT_TABLET_QUERY)
  // Until a view is chosen on the switch, the one that suits the screen (and follows it when
  // a tablet is turned); once chosen, that one.
  // Remembered on this device (spec 30): the calendar opens in the view chosen last.
  const [chosen, setChosen] = useStoredState<View | null>('anemo.calendar.view', null, (v): v is View | null => v === null || (typeof v === 'string' && v in FC_VIEW))
  const view = chosen ?? defaultView({ desktop, portraitTablet })
  // The date used by the day list, view switches and both create actions.
  const [jump, setJump] = useState<string | null>(null)
  const [selected, setSelected] = useState(startDate ?? today())
  const phoneMonth = !desktop && view === 'month'
  const [range, setRange] = useState<{ start: string; end: string } | null>(null)
  // The days of the view itself (a month view's range also holds the days around it).
  const [shown, setShown] = useState<{ start: string; end: string } | null>(null)
  const [title, setTitle] = useState('')
  const [open, setOpen] = useState<Open>(null)
  const [trashOpen, setTrashOpen] = useState(false)
  const [calendarsOpen, setCalendarsOpen] = useState(false)
  // What the sidebar's switcher shows: a project's events and tasks, those of no project, or all.
  const scope = useScope()
  const occurrences = useOccurrencesIn(range, scope)
  const tasks = useTasksDue(range ? dayOf(new Date(range.start)) : null, range ? dayOf(new Date(range.end)) : null)
  const saveEvent = useSaveEvent()
  const changeOccurrence = useChangeOccurrence()
  const updateTask = useUpdateTask()
  const linkedId = params.get('event')
  const linked = useEvent(linkedId)
  // A link to an event that isn't there (deleted, or in the trash): a note until you move on.
  const [missing, setMissing] = useState<string | null>(null)
  const error = occurrences.error ?? saveEvent.error ?? changeOccurrence.error ?? updateTask.error

  // In All, an event without a colour of its own takes its project's, so the projects can be told apart.
  const projects = useProjects()
  const legend = useMemo(() => (scope.kind === 'all' ? (projects.data ?? []).filter((p) => !p.archived) : []), [projects.data, scope.kind])
  const entries = useMemo<EventInput[]>(() => {
    const projectColor = new Map(legend.map((p) => [p.id, p.color]))
    const colorFor = (o: Occurrence) => o.color ?? (o.project_id ? projectColor.get(o.project_id) : undefined)
    const events = (occurrences.data ?? []).map((o) => ({
      id: `${o.event_id}:${o.original_start}`,
      title: o.title,
      start: o.all_day ? o.start_date! : o.start_at,
      // FullCalendar's all-day end is the day after the last day.
      end: o.all_day ? addDays(o.end_date!, 1) : o.end_at,
      allDay: o.all_day,
      extendedProps: { occurrence: o },
      ...(colorFor(o) ? { backgroundColor: colorFor(o), borderColor: colorFor(o) } : {}),
    }))
    const due = (tasks.data ?? []).filter((t) => inScope(scope, t.project_id)).map((t) => ({
      id: `task:${t.id}`,
      title: t.title,
      start: t.due_time ? `${t.due_date}T${t.due_time}` : t.due_date!,
      allDay: !t.due_time,
      durationEditable: false,
      classNames: ['fc-task', ...(t.status === 'done' || t.status === 'cancelled' ? ['fc-task-done'] : [])],
      extendedProps: { task: t },
    }))
    return [...events, ...due]
  }, [occurrences.data, tasks.data, scope, legend])

  const api = () => calendar.current?.getApi()
  const shownLink = useRef<string | null>(null)
  useEffect(() => {
    const event = linked.data
    if (!event || shownLink.current === event.id) return
    shownLink.current = event.id
    const day = linkedEventDay(event, today())
    api()?.gotoDate(day) // motion-ok: a link arrives with the page and opens the event's dialog over it
    setSelected(day)
    setOpen({ kind: 'stored', event })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked.data])
  useEffect(() => {
    if (!linkedId || !linked.isError) return
    setMissing(linkedId)
    setParams((p) => { p.delete('event'); return p }, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked.isError, linkedId])
  /** Closing an event opened by its link: the address no longer names it. */
  const closeLinked = () => {
    setOpen(null)
    shownLink.current = null
    setParams((p) => { p.delete('event'); return p }, { replace: true })
  }
  // Another view, or other days: one view transition (viewMotion.ts). The new view's events
  // are loaded before its picture is taken, so it arrives drawn with them.
  const queryClient = useQueryClient()
  const settled = () => {
    const shownView = api()?.view
    if (!shownView) return Promise.resolve()
    const next = { start: shownView.activeStart.toISOString(), end: shownView.activeEnd.toISOString() }
    return Promise.all([
      queryClient.ensureQueryData(occurrencesQuery(next, scope.kind === 'project' ? scope.project.id : null)),
      queryClient.ensureQueryData(tasksDueQuery(dayOf(shownView.activeStart), dayOf(shownView.activeEnd))),
    ])
  }
  /** Which way a jump to `day` goes, seen from the days shown now. */
  const towards = (day: Date) => {
    const shownView = api()?.view
    return shownView ? dateMotion(day, shownView.currentStart, shownView.currentEnd) : 'fade'
  }
  const pickDay = (day: string) => {
    moveCalendar(towards(new Date(`${day}T00:00`)), () => { api()?.gotoDate(day); setSelected(day) }, settled)
  }
  const changeView = (next: View) => {
    if (next === view) return
    // Every view switch is the same cross-fade (viewMotion.ts).
    moveCalendar('fade', () => { setChosen(next); api()?.changeView(FC_VIEW[next][device], selected) }, settled)
  }
  // Turning a tablet or resizing the window: the same choice, in the other layout (or the
  // view that suits it, while none was chosen).
  useEffect(() => {
    if (api()?.view.type !== FC_VIEW[view][device]) {
      api()?.changeView(FC_VIEW[view][device], selected) // motion-ok: tablet turned
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device, view])
  // A time grid opens at 7:00 (scrollTime only applies to the first view shown, and a
  // phone starts in the agenda).
  useEffect(() => {
    if (view !== 'week' && view !== 'day') return
    const frame = requestAnimationFrame(() => api()?.scrollToTime('07:00:00'))
    return () => cancelAnimationFrame(frame)
  }, [view, device])

  // Phone month: which days have something on them, with up to three colours each.
  const dots = useMemo(() => {
    const byDay = new Map<string, (string | null)[]>()
    for (const e of entries) for (const d of daysOf(e)) byDay.set(d, [...(byDay.get(d) ?? []), colorOf(e)])
    return byDay
  }, [entries])
  const dayCell = (arg: DayCellContentArg) => {
    const found = dots.get(dayOf(arg.date)) ?? []
    return (
      <div className="flex flex-col items-center gap-1 py-1">
        <span className="fc-phone-day-number">{arg.date.getDate()}</span>
        <span className="flex h-1.5 items-center gap-0.5" aria-label={found.length ? t('{n} planned', { n: found.length }) : undefined}>
          {found.slice(0, 3).map((color, i) => (
            <span key={i} className={cn('h-1.5 w-1.5 rounded-full', !color && 'border border-muted')}
              style={color ? { backgroundColor: color } : undefined} />
          ))}
        </span>
      </div>
    )
  }
  const openEntry = (entry: EventInput) => {
    const task = entry.extendedProps?.task as Task | undefined
    if (task) setOpen({ kind: 'task', task })
    else setOpen({ kind: 'event', occurrence: entry.extendedProps?.occurrence as Occurrence })
  }
  const newEvent = () =>
    setOpen({ kind: 'event', occurrence: null, defaults: { date: selected, time: '09:00' } })

  const onDateClick = (arg: DateClickArg) => {
    // Phone month: a tap chooses the day (its list shows below); "+" adds to it.
    if (phoneMonth) {
      const day = arg.dateStr.slice(0, 10)
      if (shown && (day < shown.start || day >= shown.end)) pickDay(day)
      else setSelected(day)
      return
    }
    const defaults = arg.allDay ? { date: arg.dateStr.slice(0, 10) } : { date: dayOf(arg.date), time: arg.date.toTimeString().slice(0, 5) }
    setSelected(defaults.date)
    setOpen({ kind: 'event', occurrence: null, defaults })
  }

  /** An entry was dragged to another time (or resized): save its new times. */
  // Open tasks of what the switcher shows that have no date: dragged onto a day, they get one.
  const allTasks = useTasks()
  const unscheduled = useMemo(
    () => (allTasks.data ?? []).filter((t) => !t.due_date && t.status !== 'done' && t.status !== 'cancelled' && inScope(scope, t.project_id)),
    [allTasks.data, scope],
  )
  const onDropTask = (arg: DropArg) => {
    const id = arg.draggedEl.dataset.taskId
    if (!id) return
    updateTask.mutate({ id, body: { due_date: dayOf(arg.date), due_time: arg.allDay ? null : `${arg.date.toTimeString().slice(0, 5)}:00` } })
  }
  const onMoved = (arg: EventDropArg | EventResizeDoneArg) => {
    const { start, end, allDay } = arg.event
    if (!start) return arg.revert()
    const task = arg.event.extendedProps.task as Task | undefined
    if (task) {
      const body = { due_date: dayOf(start), due_time: allDay ? null : `${start.toTimeString().slice(0, 5)}:00` }
      return updateTask.mutate({ id: task.id, body }, { onError: arg.revert })
    }
    const o = arg.event.extendedProps.occurrence as Occurrence
    const lengthMs = new Date(o.end_at).getTime() - new Date(o.start_at).getTime()
    const until = end ?? new Date(start.getTime() + lengthMs)
    if (o.recurring) {
      // Dragging one occurrence of a repeating event only moves that one.
      return changeOccurrence.mutate(
        { eventId: o.event_id, originalStart: o.original_start, body: { start_at: start.toISOString(), end_at: until.toISOString() } },
        { onError: arg.revert },
      )
    }
    const body = {
      title: o.title, description: o.description, location: o.location, rrule: null, tz: browserTimeZone(),
      remind_minutes: o.remind_minutes, color: o.color, task_id: o.task_id, all_day: allDay,
      start_at: allDay ? null : start.toISOString(),
      end_at: allDay ? null : until.toISOString(),
      start_date: allDay ? dayOf(start) : null,
      end_date: allDay ? addDays(dayOf(until), -1) : null,
    }
    saveEvent.mutate({ id: o.event_id, body }, { onError: arg.revert })
  }

  // The shared Segmented: its highlight slides to the chosen view.
  const segmented = (
    <Segmented label={t('View')} value={view} onChange={changeView} className="p-0.5 max-md:w-full"
      options={(Object.keys(FC_VIEW) as View[]).map((v) => ({ value: v, label: t(VIEW_LABEL[v][device]) }))} />
  )

  // On a phone the arrows are slim: with Today they must fit beside the Dynamic Island.
  const ARROW = 'shrink-0 max-md:w-8! md:-mx-1'
  const previous = <Button size="icon" variant="ghost" className={ARROW} aria-label={t('Previous')} onClick={() => moveCalendar('prev', () => api()?.prev(), settled)}><ChevronLeft className="h-4 w-4" /></Button>
  const next = <Button size="icon" variant="ghost" className={ARROW} aria-label={t('Next')} onClick={() => moveCalendar('next', () => api()?.next(), settled)}><ChevronRight className="h-4 w-4" /></Button>
  return (
    <div className={cn('flex h-full flex-col px-3 pb-3 pt-2 md:px-6 md:pb-6 md:pt-1', phoneMonth && 'overflow-y-auto')}>
      {/* The month or week shown is the page's title, with the arrows around it. On a phone the
          title is short and stands alone (what is shown is the line under it) and the arrows sit
          at the right; the view switch and Today are the page's chips, the Trash is in its ⋯. */}
      <PageHeader title={<span aria-live="polite" className="calendar-title inline-block">{(desktop || !shown ? title : shortTitle(shown, view === 'month', dateLocale() ?? navigator.language)) || t('Calendar')}</span>}
        before={desktop ? previous : undefined} after={desktop ? next : undefined}
        // On a phone the action sits in the date row to keep the schedule clear.
        primary={desktop && (
          <Button size="sm" variant="primary" icon={<Plus className="h-4 w-4" />} onClick={newEvent}>{t('New event')}</Button>
        )}
        menu={[
          { label: t('New task'), icon: <CheckSquare />, onSelect: () => setOpen({ kind: 'task', task: null }) },
          { label: t('Calendars…'), icon: <CalendarRange />, onSelect: () => setCalendarsOpen(true) },
          { label: t('Trash'), icon: <Trash2 />, onSelect: () => setTrashOpen(true) },
        ]}
        // On a phone the view switch has a line of its own under the project chip and Today:
        // in one line with them it was squeezed, and Today's touch area covered "Agenda".
        chipsClassName="flex items-center gap-2 max-md:shrink-0 max-[360px]:gap-1.5 md:mb-3 md:flex-wrap"
        chips={
          <>
            {desktop && <div className="min-w-0">{segmented}</div>}
            {/* A pill like the project chip beside it: same height and shape on every screen;
                on touch its 44 px tap area is invisible (touch-target), not a bigger pill. */}
            <button type="button" onClick={() => moveCalendar(towards(new Date()), () => { api()?.today(); setSelected(today()) }, settled)}
              className="relative touch-target flex h-8 shrink-0 items-center rounded-full border border-border px-3 text-sm font-medium text-muted transition-colors hover:border-border-strong hover:text-text">
              {t('Today')}
            </button>
            <button type="button" onClick={() => setJump(selected)} aria-label={t('Jump to date')} title={desktop ? t('Jump to date') : undefined}
              className="press relative flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 text-sm font-medium text-muted touch-target hover:border-border-strong hover:text-text">
              <CalendarDays aria-hidden className="size-4" />
              <span className="max-[410px]:sr-only">{new Date(`${selected}T12:00`).toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short' })}</span>
            </button>
            {!desktop && (
              <button type="button" aria-label={t('New event')} onClick={newEvent}
                className="press relative ml-auto flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast shadow-soft touch-target">
                <Plus className="size-5" />
              </button>
            )}
          </>
        }>
        {!desktop && <span className="-mr-1 flex shrink-0 items-center">{previous}{next}</span>}
      </PageHeader>
      {!desktop && <div className="mb-3 mt-2 shrink-0">{segmented}</div>}
      {error && <p className="mb-2 text-sm text-error">{errorMessage(error)}</p>}
      {missing && <MissingEventNotice eventId={missing} onOpenTrash={() => setTrashOpen(true)} onClose={() => setMissing(null)} />}

      <div className={desktop ? 'flex min-h-0 flex-1 gap-3' : 'contents'}>
      {/* Wide screens: a column with a small month, the projects' colours (in All) and the tasks without a date. */}
      {desktop && (
        <aside aria-label={t('Calendar tools')} className="hidden w-60 shrink-0 flex-col gap-3 overflow-y-auto lg:flex">
          <MiniMonth shown={shown} today={today()} selected={selected} onPick={pickDay} />
          {legend.length > 0 && (
            <section aria-label={t('Projects')} className="shrink-0 rounded-card border border-border bg-card p-3 text-sm shadow-soft">
              <h2 className="pb-1 text-xs font-semibold">{t('Projects')}</h2>
              <div className="max-h-28 overflow-y-auto">
                {legend.map((p) => (
                  <div key={p.id} className="flex h-7 items-center gap-2">
                    <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: p.color }} />
                    <span className="min-w-0 truncate">{p.name}</span>
                  </div>
                ))}
                <div className="flex h-7 items-center gap-2 text-muted">
                  <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" /> {t('No project')}
                </div>
              </div>
            </section>
          )}
          <UnscheduledTasks tasks={unscheduled} onOpen={(task) => setOpen({ kind: 'task', task })} />
        </aside>
      )}
      {/* .calendar-view: what a view switch animates (viewMotion.ts). */}
      <div className={cn(
        'calendar-view min-w-0 rounded-card border border-border bg-card p-2 shadow-soft md:p-3',
        // A phone's calendar has the whole width; the month grid sizes itself, the rest fills.
        desktop ? 'min-h-0 flex-1' : 'border-0 bg-transparent p-0 shadow-none',
        !desktop && !phoneMonth && 'min-h-0 flex-1',
        !desktop && 'fc-phone',
      )}>
        <FullCalendar
          ref={calendar}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          views={CUSTOM_VIEWS}
          initialView={FC_VIEW[view][device]}
          initialDate={startDate}
          headerToolbar={false}
          height={phoneMonth ? 'auto' : '100%'}
          locale={FC_LOCALE[currentLocale()] ?? navigator.language}
          firstDay={1}
          nowIndicator
          dayMaxEvents
          dayMaxEventRows={desktop ? true : 2}
          fixedWeekCount={desktop}
          editable
          droppable
          drop={onDropTask}
          eventDisplay={phoneMonth ? 'none' : 'auto'}
          dayCellContent={phoneMonth ? dayCell : undefined}
          dayCellClassNames={(arg) => (phoneMonth && dayOf(arg.date) === selected ? ['fc-day-selected'] : [])}
          eventTimeFormat={TIME_FORMAT}
          slotLabelFormat={desktop ? TIME_FORMAT : HOUR_FORMAT}
          dayHeaderFormat={desktop || view === 'month' ? undefined : { weekday: 'short', day: 'numeric' }}
          listDayFormat={{ weekday: 'short', month: 'short', day: 'numeric' }}
          listDaySideFormat={false}
          scrollTime="07:00:00"
          events={entries}
          datesSet={(arg) => {
            // Moving on to other days: the note about a missing event has had its turn.
            setMissing((id) => (id && shown ? null : id))
            setRange({ start: arg.start.toISOString(), end: arg.end.toISOString() })
            setTitle(arg.view.title)
            const start = dayOf(arg.view.currentStart)
            const end = dayOf(arg.view.currentEnd)
            setShown({ start, end })
            // FullCalendar includes neighbouring days in its fetch range. They
            // must not keep last month's selection after paging to a new month.
            setSelected((day) => day >= start && day < end ? day : start)
          }}
          dateClick={onDateClick}
          eventClick={(arg) => {
            // A click on a synced event's source badge opens the original instead.
            if (!onSourceLink(arg.jsEvent.target)) openEntry({ extendedProps: arg.event.extendedProps })
          }}
          eventContent={(arg) => {
            const occurrence = arg.event.extendedProps.occurrence as Occurrence | undefined
            return occurrence && showsSource(occurrence) ? <SyncedEventContent arg={arg} occurrence={occurrence} /> : true
          }}
          eventDrop={onMoved}
          eventResize={onMoved}
          noEventsContent={() => (
            <EmptyState icon={<CalendarDays />} title={t('Nothing planned')}
              action={<Button variant="secondary" icon={<Plus className="size-4" />} onClick={newEvent}>{t('Add an event')}</Button>} />
          )}
        />
      </div>
      </div>
      {/* A phone's month lists the chosen day's entries under it; it comes and goes with the month (viewMotion.ts). */}
      {phoneMonth && <div className="calendar-daylist"><DayList day={selected} entries={entries} onOpen={openEntry} /></div>}

      {jump !== null && (
        <Dialog open onOpenChange={(value) => { if (!value) setJump(null) }} title={t('Jump to date')}>
          <form className="flex flex-col gap-4" onSubmit={(e) => {
            e.preventDefault()
            if (!validDay(jump)) return
            setJump(null)
            pickDay(jump)
          }}>
            <Input type="date" aria-label={t('Date')} value={jump} onChange={(e) => setJump(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setJump(null)}>{t('Cancel')}</Button>
              <Button type="submit" variant="primary" disabled={!validDay(jump)}>{t('Open')}</Button>
            </div>
          </form>
        </Dialog>
      )}

      <Lingering value={open?.kind === 'event' && open}>
        {(shown) => <EventDialog occurrence={shown.occurrence} defaults={shown.defaults} onClose={() => setOpen(null)} />}
      </Lingering>
      <Lingering value={open?.kind === 'stored' && open}>
        {(shown) => <StoredEventDialog event={shown.event} onClose={closeLinked} />}
      </Lingering>
      <Lingering value={open?.kind === 'task' && open}>
        {(shown) => <TaskDialog task={shown.task} onClose={() => setOpen(null)}
          defaults={shown.task ? undefined : { due_date: selected, project_id: scope.kind === 'project' ? scope.project.id : null }} />}
      </Lingering>
      <ItemTrashDialog kind="event" open={trashOpen} onOpenChange={setTrashOpen} />
      {calendarsOpen && <CalendarsDialog onClose={() => setCalendarsOpen(false)} />}
    </div>
  )
}
