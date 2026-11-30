/**
 * One-off changes of the planning times (docs/specs/31-day-plan.md §11): a day or a range of
 * days gets another planning time, or is skipped (no morning prompt, and it doesn't break the
 * streak). The weekly times stay as they are, and apply again once the dates have passed.
 *
 * A Dialog: a bottom sheet on a phone, a dialog from `md` up. Opened from the widget's
 * "Next prompt … · Change" and from Settings → Day plan. It also lists the changes going on
 * now and to come (OverrideList), each with a remove button.
 */
import { useState } from 'react'
import { CalendarX, Clock, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Input'
import { Segmented } from '@/components/ui/Segmented'
import { toast } from '@/components/ui/toast'
import { useToday } from '@/hooks/useNow'
import { dateLocale, t } from '@/lib/i18n'
import { dayOf } from '@/features/tasks/dates'
import { type Override, useAddOverride, useOverrides, useRemoveOverride } from './api'

type Kind = 'time' | 'skip'

export function ScheduleChangeDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const today = dayOf(new Date(useToday()))
  const add = useAddOverride()
  const [start, setStart] = useState(today)
  const [end, setEnd] = useState('')
  const [kind, setKind] = useState<Kind>('time')
  const [time, setTime] = useState('09:00')
  const submit = () => {
    add.mutate(
      { start, end: end && end > start ? end : null, time: kind === 'time' ? time : null },
      {
        onSuccess: () => {
          setEnd('')
          toast({ message: t('Saved: the weekly times stay as they are.') })
        },
        onError: (err) => toast({ message: errorMessage(err), level: 'error' }),
      },
    )
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('Change the planning time')}
      description={t('For a day or a few days that break the weekly pattern.')}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Close')}</Button>
          <Button variant="primary" loading={add.isPending} disabled={!start || (kind === 'time' && !time)} onClick={submit}>
            {kind === 'skip' ? t('Skip these days') : t('Save the time')}
          </Button>
        </>
      }>
      <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
        {/* Two date fields side by side from `sm`, one under the other on a narrow phone. */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('From')}>
            <Input type="date" value={start} min={today} onChange={(e) => e.target.value && setStart(e.target.value)} />
          </Field>
          <Field label={t('Until (optional)')}>
            <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        <Segmented<Kind> label={t('What changes')} value={kind} onChange={setKind}
          options={[{ value: 'time', label: t('Different time') }, { value: 'skip', label: t('Skip') }]} />
        {kind === 'time' ? (
          <Field label={t('Planning time')}>
            <Input type="time" className="w-auto" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        ) : (
          <p className="text-sm text-muted">{t('No “Plan your day” on these days, and they don’t break your streak.')}</p>
        )}
      </form>
      <div className="mt-5">
        <h3 className="mb-1 text-sm font-medium">{t('Changes coming up')}</h3>
        <OverrideList empty={t('None: the weekly times apply.')} />
      </div>
    </Dialog>
  )
}

function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
}

function overrideText(o: Override): string {
  const days = o.end > o.start ? t('{from} – {to}', { from: dayLabel(o.start), to: dayLabel(o.end) }) : dayLabel(o.start)
  return o.time ? t('{days}: at {time}', { days, time: o.time }) : t('{days}: skipped', { days })
}

/** The changes going on now and to come, each with a remove button. */
export function OverrideList({ empty }: { empty: string }) {
  const overrides = useOverrides()
  const remove = useRemoveOverride()
  const list = overrides.data ?? []
  if (overrides.isSuccess && list.length === 0) return <p className="text-sm text-muted">{empty}</p>
  return (
    <ul aria-label={t('Changes coming up')} className="flex flex-col">
      {list.map((o) => (
        <li key={o.id} className="swap-in flex min-w-0 items-center gap-2 py-1">
          <span className="text-muted" aria-hidden>{o.time ? <Clock className="h-4 w-4" /> : <CalendarX className="h-4 w-4" />}</span>
          <span className="min-w-0 flex-1 truncate text-sm">{overrideText(o)}</span>
          <Button size="icon" variant="ghost" aria-label={t('Remove “{change}”', { change: overrideText(o) })}
            loading={remove.isPending && remove.variables === o.id} onClick={() => remove.mutate(o.id)}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </li>
      ))}
    </ul>
  )
}
