/**
 * The capture sheet (docs/specs/34-capture.md): one line, read as you type (parse.ts),
 * saved with Enter as a task, an event or a line on today's daily note. Ctrl+Enter hands
 * the text to Anemo in a new chat instead. A dialog on desktop and tablet, a bottom sheet
 * on phones (the Dialog component does both).
 */
import { type KeyboardEvent, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { MessageSquarePlus, X } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { offlineCopyOn, queueCapture } from '@/lib/offlineCopy'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Segmented } from '@/components/ui/Segmented'
import { toast } from '@/components/ui/toast'
import { useSaveEvent } from '@/features/calendar/api'
import { addNote } from '@/features/home/dailyNote'
import { useDailyNote } from '@/features/home/useDailyNote'
import { useCreateTask, useProjects } from '@/features/tasks/api'
import { formatDay, today } from '@/features/tasks/dates'
import { saveDraft } from '@/lib/drafts'
import { cn } from '@/lib/cn'
import { msg, t } from '@/lib/i18n'
import { type CaptureKind, useCapture } from './captureStore'
import { type Capture, type Part, parseCapture, withDefaultDay } from './parse'

const KIND_LABELS: Record<CaptureKind, string> = { task: msg('Task'), event: msg('Event'), note: msg('Daily note') }

/** How a recognised part reads on its chip. */
function chipLabel(part: Part, c: Capture): string {
  switch (part.kind) {
    case 'day': return c.date ? formatDay(c.date) : part.text
    case 'time': return c.time ?? part.text
    case 'length': return `~${c.minutes} min`
    case 'priority': return [t('Low'), t('Medium'), t('High')][c.priority - 1] ?? part.text
    case 'reminder': return t('Remind {n} min before', { n: c.remind ?? 0 })
    default: return part.text
  }
}

/** The local time `date` at `time` as an instant (what the events API takes). */
function instant(date: string, time: string): string {
  return new Date(`${date}T${time}:00`).toISOString()
}

export function CaptureSheet() {
  const { open, session } = useCapture()
  // Remounted on every open, so it starts from what it was opened with.
  return open ? <CaptureBody key={session} /> : null
}

function CaptureBody() {
  const { text: initial, kind: initialKind, close } = useCapture()
  const [text, setText] = useState(initial)
  const [kind, setKind] = useState<CaptureKind>(initialKind)
  const [ignored, setIgnored] = useState<Set<string>>(() => new Set())
  const navigate = useNavigate()
  const createTask = useCreateTask()
  const saveEvent = useSaveEvent()
  const projects = useProjects()
  const daily = useDailyNote('today', null)
  const parsed = useMemo(() => withDefaultDay(parseCapture(text, undefined, ignored)), [text, ignored])
  const project = parsed.project
    ? (projects.data ?? []).find((p) => p.name.toLowerCase().startsWith(parsed.project!.toLowerCase()))
    : undefined
  // The length is an event's length, or a task's estimate (spec 36).
  const parts = parsed.parts.filter((p) => kind !== 'note' || p.kind === 'tag')
  const busy = createTask.isPending || saveEvent.isPending

  const done = (message: string) => {
    toast({ message })
    close()
  }

  const save = () => {
    const title = parsed.title.trim()
    if (!title || busy) return
    if (kind === 'note') {
      if (!daily.note) return
      daily.apply(addNote(text.trim(), daily.note.heading))
      done(t('Added to today’s note.'))
      return
    }
    if (kind === 'event') {
      const date = parsed.date ?? today()
      const timed = parsed.time !== null
      const start = timed ? instant(date, parsed.time!) : null
      const end = timed ? new Date(new Date(start!).getTime() + (parsed.minutes ?? 60) * 60_000).toISOString() : null
      saveEvent.mutate(
        {
          body: {
            title, description: '', location: '', all_day: !timed,
            start_at: start, end_at: end, start_date: timed ? null : date, end_date: timed ? null : date,
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
            rrule: parsed.rrule, remind_minutes: parsed.remind, project_id: project?.id ?? null,
          },
        },
        { onSuccess: () => done(t('Event added.')), onError: (err) => toast({ message: errorMessage(err) }) },
      )
      return
    }
    const body = {
      title, due_date: parsed.date, due_time: parsed.time, priority: parsed.priority, tags: parsed.tags,
      rrule: parsed.rrule, remind_minutes: parsed.remind, estimate_minutes: parsed.minutes, project_id: project?.id ?? null,
    }
    // Offline, with "Keep a copy on this device": it waits on the device and goes when the
    // connection is back (useOfflineSync), instead of being lost.
    const keep = () => void queueCapture('task', body).then(() => done(t('Saved on this device: it is sent when you are back online.')))
    if (!navigator.onLine && offlineCopyOn()) {
      keep()
      return
    }
    createTask.mutate(body, {
      onSuccess: () => done(t('Task added.')),
      onError: (err) => (!navigator.onLine && offlineCopyOn() ? keep() : toast({ message: errorMessage(err) })),
    })
  }

  const askAnemo = () => {
    // The new chat's box starts with the text (its draft), ready to send.
    saveDraft('chat:new', text.trim())
    close()
    navigate('/')
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) askAnemo()
    else save()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={t('Capture')} className="md:w-[min(94vw,560px)]"
      description={t('Type it the way you would say it. Enter saves; Ctrl+Enter asks Anemo.')}
      footer={
        <>
          <Button variant="ghost" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={askAnemo} className="mr-auto">
            {t('Ask Anemo')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!parsed.title.trim() || (kind === 'note' && !daily.ready)} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }>
      <div className="flex flex-col gap-3">
        <Segmented<CaptureKind> label={t('Save as')} value={kind} onChange={setKind} size="sm"
          options={(['task', 'event', 'note'] as const).map((k) => ({ value: k, label: t(KIND_LABELS[k]) }))} />
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown}
          aria-label={t('What to capture')} data-testid="capture-input"
          placeholder={kind === 'note' ? t('A line for today’s note') : t('Call the bank fri 14:00 !high')}
          className="h-11 w-full rounded-control border border-border bg-surface px-3 text-base focus:border-accent focus:outline-none" />
        {/* What was understood: each chip can be taken back (its words stay in the title). */}
        {parts.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={t('Understood')} data-testid="capture-chips">
            {parts.map((p) => (
              <li key={p.id}>
                <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft py-0.5 pl-2.5 pr-1 text-sm">
                  {p.kind === 'project' ? (project?.name ?? p.text) : chipLabel(p, parsed)}
                  <button type="button" aria-label={t('Keep “{text}” in the title', { text: p.text })}
                    onClick={() => setIgnored(new Set([...ignored, p.id]))}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-muted hover:text-text relative touch-target">
                    <X className="h-3 w-3" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className={cn('text-xs text-muted', kind === 'note' && 'hidden')}>
          {t('At the end: a day (fri, tomorrow, in 3 days, 12.12), a time (14:00), ~45m, every monday, +project, #tag, !high, remind 15m.')}
        </p>
      </div>
    </Dialog>
  )
}
