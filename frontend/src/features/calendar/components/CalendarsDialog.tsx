/**
 * Calendar > ⋯ > Calendars (docs/specs/35-calendar-subscriptions.md): outside calendars
 * you subscribe to (an ICS or webcal address from Google, Outlook, iCloud, a school), and
 * the private address that publishes yours to your phone's calendar.
 */
import { useState } from 'react'
import { Copy, RefreshCw, Trash2 } from 'lucide-react'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Switch } from '@/components/ui/Switch'
import { toast } from '@/components/ui/toast'
import { useProjects } from '@/features/tasks/api'
import { formatAgo } from '@/lib/format'
import { plural, t } from '@/lib/i18n'
import {
  type Subscription,
  useAddSubscription,
  useChangeSubscription,
  useFeed,
  useNewFeed,
  useRefreshSubscription,
  useRemoveSubscription,
  useStopFeed,
  useSubscriptions,
} from '../api'

const REFRESH = [15, 30, 60, 180, 720, 1440]
const COLORS = ['#2a6df4', '#1f9d6b', '#e0457b', '#f06a2c', '#6b5cf6', '#5f6b7a']

function SubscriptionRow({ sub }: { sub: Subscription }) {
  const change = useChangeSubscription()
  const refresh = useRefreshSubscription()
  const remove = useRemoveSubscription()
  const status = sub.last_error
    ? t('Could not fetch: {error}', { error: sub.last_error })
    : sub.fetched_at
      ? `${plural(sub.event_count, '{n} event', '{n} events')} · ${t('updated {when}', { when: formatAgo(sub.fetched_at) })}`
      : t('Fetching…')
  return (
    <li className="flex flex-col gap-2 rounded-control border border-border p-3" data-testid="subscription">
      <div className="flex items-center gap-2">
        <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ background: sub.color ?? 'var(--accent)' }} />
        <span className="min-w-0 flex-1 truncate font-medium">{sub.name}</span>
        <span className="min-w-0 truncate text-xs text-muted">{sub.host}</span>
      </div>
      <p className={sub.last_error ? 'text-xs text-error' : 'text-xs text-muted'}>{status}</p>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Switch label={t('Counts as busy')} checked={sub.busy} onChange={(busy) => change.mutate({ id: sub.id, body: { busy } })} />
          {t('Counts as busy')}
        </label>
        <Button size="sm" variant="ghost" className="ml-auto" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={refresh.isPending}
          onClick={() => refresh.mutate(sub.id)} aria-label={t('Refresh')}><span className="max-sm:sr-only">{t('Refresh')}</span></Button>
        <Button size="sm" variant="ghost" icon={<Trash2 className="h-3.5 w-3.5" />} loading={remove.isPending}
          onClick={() => remove.mutate(sub.id, { onError: (err) => toast({ message: errorMessage(err) }) })} aria-label={t('Remove')}><span className="max-sm:sr-only">{t('Remove')}</span></Button>
      </div>
    </li>
  )
}

function AddSubscription() {
  const add = useAddSubscription()
  const projects = useProjects()
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [color, setColor] = useState(COLORS[1])
  const [projectId, setProjectId] = useState('')
  const [refresh, setRefresh] = useState('30')
  const submit = () =>
    add.mutate(
      { name: name.trim(), url: url.trim(), color, project_id: projectId || null, busy: true, refresh_minutes: Number(refresh) },
      { onSuccess: () => { setName(''); setUrl('') } },
    )
  return (
    <div className="flex flex-col gap-3">
      <Field label={t('Address')} hint={t('The ICS or webcal address your calendar app gives for sharing or subscribing (Google: “Secret address in iCal format”).')}>
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="webcal://…" inputMode="url" />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('Name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Work')} maxLength={100} />
        </Field>
        <Field label={t('Refresh every')}>
          <Select value={refresh} onValueChange={setRefresh}
            options={REFRESH.map((m) => ({ value: String(m), label: m < 60 ? plural(m, '{n} minute', '{n} minutes') : plural(m / 60, '{n} hour', '{n} hours') }))} />
        </Field>
        <Field label={t('Project')}>
          <Select value={projectId} onValueChange={setProjectId}
            options={[{ value: '', label: t('None') }, ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name }))]} />
        </Field>
        <Field label={t('Colour')}>
          <div role="radiogroup" aria-label={t('Colour')} className="flex flex-wrap gap-2 pt-1">
            {COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} onClick={() => setColor(c)}
                className="h-7 w-7 rounded-full ring-offset-2 ring-offset-card aria-checked:ring-2 aria-checked:ring-accent relative touch-target" style={{ background: c }} />
            ))}
          </div>
        </Field>
      </div>
      {add.isError && <p className="text-sm text-error">{errorMessage(add.error)}</p>}
      <div><Button variant="primary" loading={add.isPending} disabled={!name.trim() || !url.trim()} onClick={submit}>{t('Subscribe')}</Button></div>
    </div>
  )
}

function Publish() {
  const feed = useFeed()
  const make = useNewFeed()
  const stop = useStopFeed()
  const url = feed.data?.url
  const copy = async () => {
    if (!url) return
    await navigator.clipboard.writeText(url).catch(() => undefined)
    toast({ message: t('Copied') })
  }
  return (
    <div className="flex flex-col gap-2">
      {url && (
        <div className="flex items-center gap-2">
          <Input readOnly value={url} aria-label={t('Your calendar’s address')} onFocus={(e) => e.target.select()} data-testid="feed-url" />
          <Button size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => void copy()}>{t('Copy')}</Button>
        </div>
      )}
      {url && <p className="text-xs text-muted">{t('Shown only now: add it to your phone’s calendar as a subscription. Anyone with it can read your events.')}</p>}
      {!url && feed.data?.active && <p className="text-sm text-muted">{t('Your calendar is published. A new address replaces the old one.')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={make.isPending} onClick={() => make.mutate()}>
          {feed.data?.active ? t('New address') : t('Publish my calendar')}
        </Button>
        {feed.data?.active && <Button size="sm" variant="ghost" loading={stop.isPending} onClick={() => stop.mutate()}>{t('Stop publishing')}</Button>}
      </div>
    </div>
  )
}

export function CalendarsDialog({ onClose }: { onClose: () => void }) {
  const subs = useSubscriptions()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t('Calendars')} className="md:w-[min(94vw,620px)]"
      description={t('Calendars from elsewhere show here, read-only, and count as busy time. Yours can be published to your phone.')}>
      <section className="flex flex-col gap-3">
        <h3 className="text-base font-semibold">{t('Subscribed calendars')}</h3>
        {(subs.data ?? []).length > 0 && (
          <ul className="flex flex-col gap-2">{subs.data!.map((s) => <SubscriptionRow key={s.id} sub={s} />)}</ul>
        )}
        <AddSubscription />
      </section>
      <section className="mt-6 flex flex-col gap-2 border-t border-border pt-4">
        <h3 className="text-base font-semibold">{t('Publish your calendar')}</h3>
        <p className="text-sm text-muted">{t('A private address with your Anemo events, for your phone’s calendar and its widgets.')}</p>
        <Publish />
      </section>
    </Dialog>
  )
}
