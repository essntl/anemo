/**
 * Day plan's boxes on Home (docs/specs/31-day-plan.md §2b, §3, §4): the "Plan your day"
 * form, the re-plan box ("what changed?") and the note about today. Each is a Dialog: a
 * bottom sheet on a phone, a dialog from `md` up. Which one is open is useDayPlanBox; the
 * widget's buttons and the notification links (/home?plan=form, replan, note) open them.
 *
 * Sending the form or the re-plan box starts a run that applies the plan straight away (no
 * preview step: sending is the OK); the widget shows "Planning…" until it is done.
 */
import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input, Textarea } from '@/components/ui/Input'
import { Segmented } from '@/components/ui/Segmented'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { type Draft, type Hours, type PlanForm, useAddNote, useApplyDraft, useDraft, usePlanForm, usePlanToday, useReplan } from './api'
import { openPlanBox, useDayPlanBox } from './dayPlanStore'
import { DraftPreview } from './DraftPreview'
import { ScheduleChangeDialog } from './ScheduleChangeDialog'

export function DayPlanBoxes() {
  const { open, opened } = useDayPlanBox()
  const close = (o: boolean) => !o && openPlanBox(null)
  // Keyed by each opening: a box opens empty again.
  return (
    <>
      <PlanDialog key={`form-${opened}`} open={open === 'form'} onOpenChange={close} />
      <TextDialog key={`replan-${opened}`} open={open === 'replan'} onOpenChange={close} kind="replan" />
      <TextDialog key={`note-${opened}`} open={open === 'note'} onOpenChange={close} kind="note" />
      <ScheduleChangeDialog key={`change-${opened}`} open={open === 'change'} onOpenChange={close} />
    </>
  )
}

const MAX_PRIORITIES = 3

function PlanDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const form = usePlanForm(open)
  const plan = usePlanToday()
  const [text, setText] = useState('')
  const [priorities, setPriorities] = useState<string[]>([''])
  const [hours, setHours] = useState<Hours[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // The hours start from today's events, once they are there.
  const shownHours = hours ?? form.data?.hours ?? []

  const makeDraft = useDraft()
  const applyDraft = useApplyDraft()
  const [draft, setDraft] = useState<Draft | null>(null)
  const usedHours = shownHours.filter((h) => h.start && h.end)
  const failed = (err: unknown) => toast({ message: errorMessage(err), level: 'error' })

  const submit = () => {
    plan.mutate(
      {
        text: text.trim(),
        priorities: priorities.map((p) => p.trim()).filter(Boolean).slice(0, MAX_PRIORITIES),
        hours: usedHours,
        task_ids: [...picked],
      },
      { onSuccess: () => onOpenChange(false), onError: failed },
    )
  }
  const showDraft = () =>
    makeDraft.mutate({ hours: usedHours, task_ids: [...picked] }, { onSuccess: setDraft, onError: failed })
  const apply = () => {
    if (draft) applyDraft.mutate(draft, { onSuccess: () => onOpenChange(false), onError: failed })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('Plan your day')}
      description={t('Anemo plans it with your tasks and calendar, and puts it in your tasks at once.')}
      className="md:w-[min(92vw,560px)]"
      footer={draft ? (
        <>
          <Button variant="ghost" onClick={() => setDraft(null)}>{t('Back')}</Button>
          <Button loading={plan.isPending} onClick={submit}>{t('Plan with Anemo')}</Button>
          <Button variant="primary" loading={applyDraft.isPending} disabled={draft.items.length === 0} onClick={apply}>{t('Apply')}</Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button loading={makeDraft.isPending} onClick={showDraft}>{t('Draft without Anemo')}</Button>
          <Button variant="primary" loading={plan.isPending} onClick={submit}>{t('Plan my day')}</Button>
        </>
      )}>
      {draft ? <DraftPreview draft={draft} /> : (
      <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Field label={t('What’s on today?')}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} autoFocus
            placeholder={t('Meetings, errands, energy, anything the plan should know')} />
        </Field>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium">{t('Top priorities')}</legend>
          {priorities.map((p, i) => (
            <Input key={i} value={p} maxLength={200} aria-label={t('Priority {number}', { number: i + 1 })}
              placeholder={t('Priority {number}', { number: i + 1 })}
              onChange={(e) => setPriorities((list) => list.map((x, j) => (j === i ? e.target.value : x)))} />
          ))}
          {priorities.length < MAX_PRIORITIES && (
            <Button size="sm" variant="ghost" className="self-start" icon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => setPriorities((list) => [...list, ''])}>{t('Add a priority')}</Button>
          )}
        </fieldset>
        <HoursField hours={shownHours} onChange={setHours} events={form.data?.events ?? []} />
        <TaskPicker form={form.data} loading={form.isLoading} picked={picked} onChange={setPicked} />
      </form>
      )}
    </Dialog>
  )
}

function HoursField({ hours, onChange, events }: { hours: Hours[]; onChange: (h: Hours[]) => void; events: PlanForm['events'] }) {
  const set = (i: number, patch: Partial<Hours>) => onChange(hours.map((h, j) => (j === i ? { ...h, ...patch } : h)))
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium">{t('Available hours')}</legend>
      {events.length > 0 && (
        <p className="text-xs text-muted">
          {t('From your calendar:')} {events.map((e) => (e.all_day ? e.title : `${e.title} ${e.start}–${e.end}`)).join(' · ')}
        </p>
      )}
      {hours.map((h, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <Input type="time" className="w-auto" value={h.start} aria-label={t('From')} onChange={(e) => set(i, { start: e.target.value })} />
          <span className="text-muted">–</span>
          <Input type="time" className="w-auto" value={h.end} aria-label={t('Until')} onChange={(e) => set(i, { end: e.target.value })} />
          <Segmented size="sm" label={t('Busy or free')} value={h.busy ? 'busy' : 'free'} onChange={(v) => set(i, { busy: v === 'busy' })}
            options={[{ value: 'free', label: t('Free') }, { value: 'busy', label: t('Busy') }]} />
          <Button size="icon" variant="ghost" aria-label={t('Remove')} onClick={() => onChange(hours.filter((_, j) => j !== i))}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ))}
      {hours.length < 12 && (
        <Button size="sm" variant="ghost" className="self-start" icon={<Plus className="h-3.5 w-3.5" />}
          onClick={() => onChange([...hours, { start: '09:00', end: '17:00', busy: false }])}>{t('Add hours')}</Button>
      )}
    </fieldset>
  )
}

function TaskPicker({ form, loading, picked, onChange }: { form?: PlanForm; loading: boolean; picked: Set<string>; onChange: (s: Set<string>) => void }) {
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(id)
    else next.delete(id)
    onChange(next)
  }
  const tasks = form?.tasks ?? []
  return (
    <fieldset className="flex flex-col">
      <legend className="mb-1.5 text-sm font-medium">{t('Pick tasks to include')}</legend>
      {loading && <p className="text-sm text-muted">{t('Loading…')}</p>}
      {!loading && tasks.length === 0 && <p className="text-sm text-muted">{t('No open tasks.')}</p>}
      <ul className="-mx-1 flex max-h-64 flex-col overflow-y-auto">
        {tasks.map((task) => (
          <li key={task.id}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-control px-1 py-1.5 press-row">
              <Checkbox checked={picked.has(task.id)} onChange={(e) => toggle(task.id, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate text-base">{task.title}</span>
              {(task.leftover || task.overdue) && (
                <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                  task.leftover ? 'bg-accent-soft text-accent' : 'bg-error/10 text-error')}>
                  {task.leftover ? t('left from yesterday') : t('Overdue')}
                </span>
              )}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  )
}

function TextDialog({ open, onOpenChange, kind }: { open: boolean; onOpenChange: (open: boolean) => void; kind: 'replan' | 'note' }) {
  const replan = useReplan()
  const note = useAddNote()
  const mutation = kind === 'replan' ? replan : note
  const [text, setText] = useState('')
  const submit = () => {
    if (!text.trim()) return
    mutation.mutate(text.trim(), {
      onSuccess: () => {
        onOpenChange(false)
        if (kind === 'note') toast({ message: t('Added to the day document.') })
      },
      onError: (err) => toast({ message: errorMessage(err), level: 'error' }),
    })
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}
      title={kind === 'replan' ? t('What changed?') : t('A note about today')}
      description={kind === 'replan' ? t('Anemo moves, adds or drops tasks for the rest of today.') : t('It goes into the day document’s Note section.')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Cancel')}</Button>
          <Button variant="primary" loading={mutation.isPending} disabled={!text.trim()} onClick={submit}>
            {kind === 'replan' ? t('Re-plan') : t('Add note')}
          </Button>
        </>
      }>
      <form onSubmit={(e) => { e.preventDefault(); submit() }}>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} autoFocus
          aria-label={kind === 'replan' ? t('What changed?') : t('A note about today')}
          placeholder={kind === 'replan' ? t('The meeting moved to 3, I’m done with the report…') : t('How did today go?')} />
      </form>
    </Dialog>
  )
}
