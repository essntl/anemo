/**
 * Create or edit an automation: what the agent should do, when, as which agent,
 * and what happens with the result. Runs are unattended, so the dialog also asks
 * what to do when an action would need approval.
 */
import { type ReactNode, useState } from 'react'
import { Link } from 'react-router'
import { errorMessage } from '@/api/client'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { Field, Input, Textarea } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { browserTimeZone } from '@/features/calendar/api'
import { useDestinations } from '@/features/notifications/api'
import { useProfiles } from '@/features/profiles/api'
import { useModels } from '@/features/providers/api'
import { msg, rich, t } from '@/lib/i18n'
import { type Automation, type NotifyWhen, type OnAsk, useSaveAutomation, useSchedulePreview } from '../api'
import { checksValid, runSettingsBody, runSettingsFrom } from '../runSettings'
import { AGENT_FREQUENCY_OPTIONS, defaultForm, fromSchedule, minMinutes, toSchedule } from '../scheduleForm'
import type { AutomationTemplate } from '../templates'
import { RunSettings } from './RunSettings'
import { ScheduleFields } from './ScheduleFields'

const ON_ASK_OPTIONS: { value: OnAsk; label: string }[] = [
  { value: 'pause', label: msg('Wait for me, and notify me') },
  { value: 'deny', label: msg('Skip that action and carry on') },
  { value: 'fail', label: msg('Stop the run') },
]
const NOTIFY_OPTIONS: { value: NotifyWhen; label: string }[] = [
  { value: 'agent_decides', label: msg('When the agent has something to tell me') },
  { value: 'always', label: msg('Every result') },
  { value: 'on_failure', label: msg('Only when it fails') },
  { value: 'never', label: msg('Never') },
]

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-5 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">{title}</h3>
      {hint && <p className="mb-3 mt-0.5 text-xs text-muted">{hint}</p>}
      <div className={hint ? '' : 'mt-3'}>{children}</div>
    </section>
  )
}

export function AutomationDialog({ automation, template, onClose }: { automation: Automation | null; template?: AutomationTemplate; onClose: () => void }) {
  const save = useSaveAutomation()
  const profiles = useProfiles()
  const models = useModels()
  const destinations = useDestinations()

  const [name, setName] = useState(automation?.name ?? template?.name ?? '')
  const [prompt, setPrompt] = useState(automation?.prompt ?? template?.prompt ?? '')
  const [schedule, setSchedule] = useState(() => (automation ? fromSchedule(automation.schedule) : (template?.schedule ?? defaultForm())))
  const [profileId, setProfileId] = useState(automation?.profile_id ?? '')
  const [modelId, setModelId] = useState(automation?.model_id ?? '')
  const [onAsk, setOnAsk] = useState<OnAsk>(automation?.on_ask ?? 'pause')
  const [notify, setNotify] = useState<NotifyWhen>(automation?.notify ?? 'agent_decides')
  // null: wherever the channels themselves are set to receive automation results.
  const [destinationIds, setDestinationIds] = useState<string[] | null>(automation?.destination_ids ?? null)
  const [documentPath, setDocumentPath] = useState(automation?.document_path ?? '')
  const [retries, setRetries] = useState(String(automation?.max_retries ?? 1))
  // A recipe brings its tool list and change check (templates.ts).
  const [runSettings, setRunSettings] = useState(() => {
    const form = runSettingsFrom(automation)
    return automation || !template ? form : { ...form, tools: template.tools ?? form.tools, checks: template.checks ?? form.checks }
  })

  // Repeating schedules keep the time zone they were made in. A one-time run is
  // entered in this browser's time zone, so it is also described in it.
  const tz = schedule.frequency === 'once' ? browserTimeZone() : (automation?.schedule.tz ?? browserTimeZone())
  const hasCheck = runSettings.checks.some((c) => c.tool.trim() !== '')
  const fewest = minMinutes(hasCheck)
  const preview = useSchedulePreview(toSchedule(schedule, tz, fewest), hasCheck)
  const usableModels = (models.data ?? []).filter((m) => m.enabled && m.provider_enabled && m.capabilities.tools)
  const channels = destinations.data ?? []
  const scheduleOk = schedule.frequency === 'manual' || preview.valid  // manual: only its event triggers
  const valid = name.trim() !== '' && prompt.trim() !== '' && scheduleOk && checksValid(runSettings.checks)

  const submit = () =>
    save.mutate(
      {
        id: automation?.id,
        body: {
          name: name.trim(),
          prompt,
          schedule: toSchedule(schedule, tz, fewest),
          enabled: automation?.enabled ?? true,
          profile_id: profileId || null,
          model_id: modelId || null,
          project_id: automation?.project_id ?? null, // set by the assistant's create_schedule; kept as it is
          on_ask: onAsk,
          notify,
          destination_ids: destinationIds,
          document_path: documentPath.trim() || null,
          max_retries: Number(retries),
          ...runSettingsBody(runSettings),
        },
      },
      { onSuccess: onClose },
    )

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} className="md:w-[min(94vw,640px)]"
      title={automation ? t('Edit “{name}”', { name: automation.name }) : t('New automation')}
      description={t('An agent does this by itself, on a schedule.')}
      footer={
        <>
          {save.isError && <span className="mr-auto self-center text-sm text-error">{errorMessage(save.error)}</span>}
          <Button variant="ghost" onClick={onClose}>{t('Cancel')}</Button>
          <Button variant="primary" loading={save.isPending} disabled={!valid} onClick={submit}>
            {automation ? t('Save') : t('Create automation')}
          </Button>
        </>
      }>
      <div className="flex flex-col gap-4">
        <Field label={t('Name')}>
          <Input value={name} maxLength={120} placeholder={t('e.g. Morning news')} autoFocus={!automation}
            onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('What should it do?')} hint={t('Written like a message to the agent. It cannot ask you questions, so say everything it needs.')}>
          <Textarea rows={5} value={prompt} maxLength={50_000}
            placeholder={t("Search for today's news about open-source AI and give me the five most important stories, each with a link.")}
            onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <ScheduleFields form={schedule} onChange={setSchedule} tz={tz} preview={preview} fewest={fewest} options={AGENT_FREQUENCY_OPTIONS} />
      </div>

      <Section title={t('Agent')}
        hint={rich('What it may do without asking comes from the profile’s permissions (<a>Agent Permissions</a>).', { a: (c) => <Link to="/settings/permissions" className="text-accent underline">{c}</Link> })}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('Profile')}>
            <Select value={profileId} onValueChange={setProfileId}
              options={[{ value: '', label: t('Default agent') }, ...(profiles.data ?? []).map((p) => ({ value: p.id, label: p.name }))]} />
          </Field>
          <Field label={t('Model')}>
            <Select value={modelId} onValueChange={setModelId}
              options={[{ value: '', label: t('Default (profile or Settings)') }, ...usableModels.map((m) => ({ value: m.id, label: m.display_name }))]} />
          </Field>
          <Field label={t('If an action needs my approval')} hint={t('Nobody is there when it runs. It is never approved automatically.')}>
            <Select value={onAsk} options={ON_ASK_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))} onValueChange={(v) => setOnAsk(v as OnAsk)} />
          </Field>
          <Field label={t('If a run fails')} hint={t('For example when the model provider is down.')}>
            <Select value={retries} onValueChange={setRetries}
              options={[
                { value: '0', label: t('Do not retry') },
                { value: '1', label: t('Retry once') },
                { value: '2', label: t('Retry twice') },
                { value: '3', label: t('Retry 3 times') },
              ]} />
          </Field>
        </div>
      </Section>

      <Section title={t('Runs##settings')}
        hint={t('Limits keep a looping model from doing damage: a run that reaches one stops and counts as failed. What it changed until then stays recorded.')}>
        <RunSettings form={runSettings} onChange={setRunSettings} editing={automation !== null} />
      </Section>

      <Section title={t('Result')} hint={t('The agent’s final answer. Every run can also be opened from the automation’s history.')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('Notify me')}>
            <Select value={notify} options={NOTIFY_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))} onValueChange={(v) => setNotify(v as NotifyWhen)} />
          </Field>
          <Field label={t('Save as a document (optional)')} hint={t('A path in Documents. {date} and {time} are filled in; the same path is replaced.')}>
            <Input value={documentPath} maxLength={300} placeholder="briefings/{date}" spellCheck={false}
              onChange={(e) => setDocumentPath(e.target.value)} />
          </Field>
        </div>
        {notify !== 'never' && channels.length > 0 && (
          <fieldset className="mt-3">
            <legend className="mb-1 text-sm font-medium">{t('Besides the app, send to')}</legend>
            <label className="flex items-center gap-2 rounded-control px-2 py-1.5 text-sm press-row">
              <input type="radio" name="destinations" className="accent-[var(--accent)]" checked={destinationIds === null}
                onChange={() => setDestinationIds(null)} />
              {t('The channels and devices set to receive automation results')}
            </label>
            <label className="flex items-center gap-2 rounded-control px-2 py-1.5 text-sm press-row">
              <input type="radio" name="destinations" className="accent-[var(--accent)]" checked={destinationIds !== null}
                onChange={() => setDestinationIds([])} />
              {t('Only these:')}
            </label>
            {destinationIds !== null && (
              <div className="ml-6 flex flex-col">
                {channels.map((c) => (
                  <label key={c.id} className="flex items-center gap-2 rounded-control px-2 py-1.5 text-sm press-row">
                    <input type="checkbox" className="accent-[var(--accent)]" checked={destinationIds.includes(c.id)}
                      onChange={(e) => setDestinationIds(e.target.checked ? [...destinationIds, c.id] : destinationIds.filter((id) => id !== c.id))} />
                    {c.name}
                    {c.type === 'webpush' && <span className="text-subtle">· {t('push')}</span>}
                    {!c.enabled && <span className="text-subtle">{t('(off)')}</span>}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        )}
        {notify !== 'never' && destinations.isSuccess && channels.length === 0 && (
          <p className="mt-3 text-sm text-muted">
            {rich('Notifications appear in the app. To also get them on your phone, turn on push notifications or add a Discord channel in <a>Settings</a>.', { a: (c) => <Link to="/settings/notifications" className="text-accent underline">{c}</Link> })}
          </p>
        )}
      </Section>
    </Dialog>
  )
}
