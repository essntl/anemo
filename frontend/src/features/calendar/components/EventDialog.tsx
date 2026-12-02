/**
 * Create or edit a calendar event.
 *
 * For an occurrence of a repeating event the dialog first asks what to change:
 * only this occurrence, or the whole series. The series is then loaded as it is
 * stored (its first occurrence), so its start date is not moved by accident.
 */
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { FilePlus2, ListPlus, Repeat as RepeatIcon, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Input'
import { Lingering } from '@/components/ui/Lingering'
import { toast } from '@/components/ui/toast'
import { Select } from '@/components/ui/Select'
import { useCurrentProject } from '@/app/projectStore'
import { useProjects } from '@/features/tasks/api'
import { Switch } from '@/components/ui/Switch'
import { plural, t } from '@/lib/i18n'
import { addDays, dayOf, REMINDER_OPTIONS, today } from '@/features/tasks/dates'
import { type Synced } from '@/features/provenance/labels'
import { ActorLine, SourceDetails } from '@/features/provenance/Provenance'
import { HistoryLink } from '@/features/activity/HistoryLink'
import { useCreateMeetingNotes } from '@/features/links/api'
import { LinksPanel } from '@/features/links/LinksPanel'
import { PluginPanels } from '@/features/plugins/slots'
import { NotesWithLinks } from '@/features/links/NotesWithLinks'
import { droppedLabels } from '@/features/links/linkTypes'
import { propertiesFor, propertyChanges, useProperties, valuesFor } from '@/features/properties/api'
import { PropertyChips } from '@/features/properties/PropertyChips'
import { NewTaskDialog } from '@/features/links/NewTaskDialog'
import { eventLink } from '@/lib/appLinks'
import {
  browserTimeZone,
  type CalendarEvent,
  type Occurrence,
  useChangeOccurrence,
  useDeleteEvent,
  useDetachEventSource,
  useEvent,
  useSaveEvent,
} from '../api'
import { fromRRule, type Repeat, REPEAT_OPTIONS, toRRule } from '../recurrence'
import { isSubscribed } from '../subscribed'

export interface NewEventDefaults {
  date: string // YYYY-MM-DD
  time?: string // HH:mm; omitted: an all-day event
}

type Mode = 'new' | 'event' | 'occurrence'

const timeOf = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

function plusOneHour(time: string): string {
  const [h, m] = time.split(':').map(Number)
  return `${String(Math.min(h + 1, 23)).padStart(2, '0')}:${String(h === 23 ? 59 : m).padStart(2, '0')}`
}

function EventForm({ mode, source, defaults, occurrence, onClose }: {
  mode: Mode
  source: CalendarEvent | null
  defaults?: NewEventDefaults
  /** The occurrence being changed (mode 'occurrence'). */
  occurrence?: Occurrence
  onClose: () => void
}) {
  const save = useSaveEvent()
  const remove = useDeleteEvent()
  const changeOne = useChangeOccurrence()
  const detach = useDetachEventSource()
  // The source fields as they are now (detaching clears them while the dialog is open).
  const [synced, setSynced] = useState<Synced>(source ?? {})
  const subscribed = isSubscribed(synced)
  const eventId = mode === 'occurrence' ? occurrence?.event_id : source?.id
  const start = source && !source.all_day ? new Date(source.start_at) : null
  const end = source && !source.all_day ? new Date(source.end_at) : null
  const firstDay = source?.start_date ?? (start ? dayOf(start) : (defaults?.date ?? today()))
  const initialRepeat = fromRRule(source?.rrule)

  const [title, setTitle] = useState(source?.title ?? '')
  const [allDay, setAllDay] = useState(source ? source.all_day : !defaults?.time)
  const [startDate, setStartDate] = useState(firstDay)
  const [endDate, setEndDate] = useState(source?.end_date ?? (end ? dayOf(end) : firstDay))
  const [startTime, setStartTime] = useState(start ? timeOf(start) : (defaults?.time ?? '09:00'))
  const [endTime, setEndTime] = useState(end ? timeOf(end) : plusOneHour(defaults?.time ?? '09:00'))
  const [repeat, setRepeat] = useState<Repeat>(initialRepeat.repeat)
  const [until, setUntil] = useState(initialRepeat.until)
  const [remind, setRemind] = useState(source?.remind_minutes != null ? String(source.remind_minutes) : '')
  const [location, setLocation] = useState(source?.location ?? '')
  const [description, setDescription] = useState(source?.description ?? '')
  // A new event belongs to the project chosen in the sidebar, unless changed here.
  const projects = useProjects()
  const currentProject = useCurrentProject()
  const [projectId, setProjectId] = useState(source ? (source.project_id ?? '') : (currentProject?.id ?? ''))
  const startValues = source?.properties ?? {}
  const [values, setValues] = useState<Record<string, unknown>>(startValues)
  const definitions = useProperties().data ?? []
  const available = propertiesFor(definitions, projectId || null, 'event')
  const dropping = droppedLabels(values, available, definitions)
  const navigate = useNavigate()
  const meetingNotes = useCreateMeetingNotes()
  const [newTask, setNewTask] = useState(false)

  const startInstant = new Date(`${startDate}T${allDay ? '00:00' : startTime}`)
  const endInstant = allDay ? new Date(`${addDays(endDate, 1)}T00:00`) : new Date(`${endDate}T${endTime}`)
  const invalid = !title.trim() || Number.isNaN(startInstant.getTime()) || Number.isNaN(endInstant.getTime()) || endInstant < startInstant
  const pending = save.isPending || changeOne.isPending
  const error = save.error ?? changeOne.error ?? remove.error ?? detach.error

  // Moving the start keeps the event's length.
  const changeStartDate = (next: string) => {
    if (endDate < next || endDate === startDate) setEndDate(next)
    setStartDate(next)
  }
  const changeStartTime = (next: string) => {
    if (startDate === endDate && endTime <= next) setEndTime(plusOneHour(next))
    setStartTime(next)
  }

  const submit = () => {
    if (mode === 'occurrence' && occurrence) {
      changeOne.mutate(
        {
          eventId: occurrence.event_id,
          originalStart: occurrence.original_start,
          body: { title: title.trim(), description, location, start_at: startInstant.toISOString(), end_at: endInstant.toISOString() },
        },
        { onSuccess: onClose },
      )
      return
    }
    const remindMinutes = remind === '' ? null : Number(remind)
    const body = {
      title: title.trim(),
      description,
      location,
      all_day: allDay,
      start_at: allDay ? null : startInstant.toISOString(),
      end_at: allDay ? null : endInstant.toISOString(),
      start_date: allDay ? startDate : null,
      end_date: allDay ? endDate : null,
      tz: browserTimeZone(),
      rrule: toRRule(repeat, until, source?.rrule ?? ''),
      remind_minutes: remindMinutes,
      color: source?.color ?? null,
      task_id: source?.task_id ?? null,
      project_id: projectId || null,
      properties: mode === 'event' ? propertyChanges(startValues, values) : valuesFor(definitions, values, projectId || null, 'event'),
    }
    save.mutate({ id: mode === 'event' ? source?.id : undefined, body }, { onSuccess: onClose })
  }

  const del = () => {
    if (mode === 'occurrence' && occurrence) {
      changeOne.mutate(
        { eventId: occurrence.event_id, originalStart: occurrence.original_start, body: { cancelled: true } },
        { onSuccess: onClose },
      )
    } else if (source) {
      remove.mutate(source.id, { onSuccess: onClose })
    }
  }

  const reminderChoices = REMINDER_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))
  const reminderOptions = REMINDER_OPTIONS.some((o) => o.value === remind)
    ? reminderChoices
    : [...reminderChoices, { value: remind, label: plural(Number(remind), '{n} minute before', '{n} minutes before') }]
  const repeatChoices = REPEAT_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))
  const heading = mode === 'new' ? t('New event') : mode === 'occurrence' ? t('This event') : source?.rrule ? t('All events in the series') : t('Event')

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} className="md:w-[min(94vw,560px)]" title={heading}
      footer={subscribed ? (
        // Mirrored from a subscribed calendar (spec 35): read-only, the next refresh would undo a change.
        <Button variant="primary" onClick={onClose}>{t('Close')}</Button>
      ) : (
        <>
          {mode !== 'new' && (
            <Button variant="ghost" className="mr-auto" icon={<Trash2 className="h-4 w-4" />} loading={remove.isPending} onClick={del}>
              {mode === 'occurrence' ? t('Delete this one') : source?.rrule ? t('Delete all') : t('Delete')}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={pending} disabled={invalid} onClick={submit}>
            {mode === 'new' ? t('Add event') : t('Save')}
          </Button>
        </>
      )}>
      <div className="flex flex-col gap-4">
        {subscribed && (
          <p role="status" className="rounded-control bg-surface-2 px-3 py-2 text-sm text-muted" data-testid="subscribed-event">
            {t('From a subscribed calendar. Change it there; it updates here on the next refresh.')}
          </p>
        )}
        <Field label={t('Title')}>
          <Input autoFocus={mode === 'new'} value={title} maxLength={300} placeholder={t('What is it?')}
            onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !invalid && submit()} />
        </Field>
        {mode !== 'occurrence' && (
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{t('All day')}</span>
            <Switch label={t('All day')} checked={allDay} onChange={setAllDay} />
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Starts')}>
            <Input type="date" value={startDate} onChange={(e) => changeStartDate(e.target.value)} />
          </Field>
          {!allDay && (
            <Field label={t('Time')}>
              <Input type="time" value={startTime} onChange={(e) => changeStartTime(e.target.value)} />
            </Field>
          )}
          <Field label={t('Ends')}>
            <Input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
          {!allDay && (
            <Field label={t('Time')}>
              <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </Field>
          )}
        </div>
        {endInstant < startInstant && <p className="-mt-2 text-sm text-error">{t('The end is before the start.')}</p>}
        {mode !== 'occurrence' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Repeat')}>
              <Select value={repeat} onValueChange={(v) => setRepeat(v as Repeat)}
                options={repeat === 'custom' ? [...repeatChoices, { value: 'custom', label: t('Custom ({rule})', { rule: source?.rrule ?? '' }) }] : repeatChoices} />
            </Field>
            {repeat !== 'none' && repeat !== 'custom' && (
              <Field label={t('Until (optional)')}>
                <Input type="date" value={until} min={startDate} onChange={(e) => setUntil(e.target.value)} />
              </Field>
            )}
            <Field label={t('Reminder')}>
              <Select value={remind} onValueChange={setRemind} options={reminderOptions} />
            </Field>
          </div>
        )}
        <Field label={t('Location')}>
          <Input value={location} maxLength={300} onChange={(e) => setLocation(e.target.value)} />
        </Field>
        {mode !== 'occurrence' && (projects.data?.length ?? 0) > 0 && (
          <Field label={t('Project')}>
            <Select value={projectId} onValueChange={setProjectId}
              options={[{ value: '', label: t('No project') }, ...(projects.data ?? []).filter((p) => !p.archived || p.id === projectId).map((p) => ({ value: p.id, label: p.name }))]} />
          </Field>
        )}
        {mode !== 'occurrence' && dropping.length > 0 && (
          <p role="status" className="text-sm text-warning">
            {t('Not allowed in this project, so they go when you save: {properties}', { properties: dropping.join(', ') })}
          </p>
        )}
        {mode !== 'occurrence' && available.length > 0 && (
          <section aria-label={t('Properties')} className="flex flex-wrap items-center gap-1.5">
            <PropertyChips available={available} values={values}
              onChange={(key, value) => {
                setValues((current) => {
                  const next = { ...current }
                  if (value === null) delete next[key]
                  else next[key] = value
                  return next
                })
              }} />
          </section>
        )}
        <Field label={t('Notes')} hint={t('Type [[ to link to a document, task, event or chat.')}>
          <NotesWithLinks rows={3} value={description} maxLength={20_000} onChange={setDescription} />
        </Field>
        {mode === 'event' && eventId && (
          <LinksPanel type="event" id={eventId} editable onOpen={(path) => { onClose(); void navigate(path) }} />
        )}
        {mode === 'event' && eventId && <PluginPanels type="event" id={eventId} />}
        {mode !== 'new' && eventId && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={<FilePlus2 className="h-3.5 w-3.5" />} loading={meetingNotes.isPending}
              onClick={() => meetingNotes.mutate(eventId, {
                onSuccess: (doc) => { onClose(); void navigate(doc.ref) },
                onError: (err) => toast({ message: errorMessage(err) }),
              })}>
              {t('Create meeting notes')}
            </Button>
            <Button size="sm" variant="secondary" icon={<ListPlus className="h-3.5 w-3.5" />} onClick={() => setNewTask(true)}>
              {t('New task')}
            </Button>
          </div>
        )}
        {mode !== 'new' && eventId && (
          <SourceDetails item={synced} detaching={detach.isPending}
            onDetach={() => detach.mutate(eventId, { onSuccess: (detached) => setSynced(detached) })} />
        )}
        {source?.created_by_actor
          ? <ActorLine created={source.created_by_actor} updated={source.updated_by_actor} />
          : source?.created_by === 'agent' && <p className="text-xs text-muted">{t('Added by an agent.')}</p>}
        {mode === 'event' && eventId && <HistoryLink type="event" id={eventId} className="self-start" />}
        {error && <p className="text-sm text-error">{errorMessage(error)}</p>}
      </div>
      <Lingering value={newTask && eventId ? eventId : null}>
        {(id) => (
          <NewTaskDialog from={{ ref: eventLink(id), title: source?.title ?? title }} projectId={source?.project_id ?? null}
            properties={source?.properties ?? {}} onClose={() => setNewTask(false)} />
        )}
      </Lingering>
    </Dialog>
  )
}

/** Edit the stored series: loads it first (the occurrence only knows its own dates). */
function SeriesForm({ eventId, onClose }: { eventId: string; onClose: () => void }) {
  const event = useEvent(eventId)
  if (!event.data) return null
  return <EventForm mode="event" source={event.data} onClose={onClose} />
}

/** An event opened by its link: the stored event (a repeating one as its whole series). */
export function StoredEventDialog({ event, onClose }: { event: CalendarEvent; onClose: () => void }) {
  return <EventForm mode="event" source={event} onClose={onClose} />
}

interface EventDialogProps {
  /** null: a new event (see `defaults`). */
  occurrence: Occurrence | null
  defaults?: NewEventDefaults
  onClose: () => void
}

export function EventDialog({ occurrence, defaults, onClose }: EventDialogProps) {
  const [scope, setScope] = useState<'one' | 'all' | null>(null)
  if (!occurrence) return <EventForm mode="new" source={null} defaults={defaults} onClose={onClose} />
  if (!occurrence.recurring) return <EventForm mode="event" source={occurrence} onClose={onClose} />
  if (scope === 'one') return <EventForm mode="occurrence" source={occurrence} occurrence={occurrence} onClose={onClose} />
  if (scope === 'all') return <SeriesForm eventId={occurrence.event_id} onClose={onClose} />
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={occurrence.title}
      description={t('This event repeats. What do you want to change?')}>
      <div className="flex flex-col gap-2">
        <Button variant="secondary" className="justify-start" onClick={() => setScope('one')}>{t('Only this event')}</Button>
        <Button variant="secondary" className="justify-start" icon={<RepeatIcon className="h-4 w-4" />} onClick={() => setScope('all')}>
          {t('All events in the series')}
        </Button>
      </div>
    </Dialog>
  )
}
