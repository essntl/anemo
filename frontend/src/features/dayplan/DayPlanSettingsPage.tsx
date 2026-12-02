/**
 * Settings → Day plan (docs/specs/31-day-plan.md §1): the whole feature (off on a new
 * install), the planning time of each weekday, the evening log, the Sunday summary, the
 * reminder before timed tasks, the model and an optional instructions document. Switching
 * it on also puts the Day plan widget on Home.
 */
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { Switch } from '@/components/ui/Switch'
import { dateLocale, t } from '@/lib/i18n'
import { useDocuments } from '@/features/documents/api'
import { normalizeLayout, showPlanWidget } from '@/features/home/layout'
import { toSaved } from '@/features/home/useHomeLayout'
import { useModels } from '@/features/providers/api'
import { useSaveSection, useSettings } from '@/features/settings/api'
import type { DayPlanSettings } from './api'
import { DraftSettings } from './DraftSettings'
import { OverrideList, ScheduleChangeDialog } from './ScheduleChangeDialog'

/** Monday first, in the app's language. */
function weekdayNames(): string[] {
  const monday = new Date(2026, 10, 30) // a Monday
  return Array.from({ length: 7 }, (_, i) =>
    new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i).toLocaleDateString(dateLocale(), { weekday: 'long' }))
}

export function DayPlanSettingsPage() {
  const settings = useSettings()
  const save = useSaveSection('day_plan')
  const saveHome = useSaveSection('home')
  const models = useModels()
  const documents = useDocuments()
  const [changing, setChanging] = useState(false)
  const [changeKey, setChangeKey] = useState(0)
  const s = settings.data?.day_plan
  const home = settings.data?.home
  if (!s || !home) return null
  const days = s.days ?? []
  const set = (patch: Partial<DayPlanSettings>) => save.mutate({ ...s, ...patch })
  const switchOn = (on: boolean) => {
    set({ enabled: on })
    if (!on) return
    // The widget waits hidden in the tray until the feature is on: show it now.
    const show = (layout: unknown[]) => toSaved(showPlanWidget(normalizeLayout(layout)))
    saveHome.mutate({
      ...home,
      layout: show(home.layout ?? []),
      mobile_layout: home.mobile_layout?.length ? show(home.mobile_layout) : [],
    })
  }
  const names = weekdayNames()
  const usable = (models.data ?? []).filter((m) => m.enabled && m.provider_enabled)
  const docs = [...(documents.data?.documents ?? [])].sort((a, b) => a.title.localeCompare(b.title))
  return (
    <div className="flex flex-col gap-(--card-gap)">
      <Card>
        <CardHeader title={t('Day plan')}
          description={t('Each morning Anemo asks what’s on today and plans it with your tasks and calendar; in the evening it logs how the day went, and on Sundays it sums up the week.')} />
        <SettingRows>
          <SettingRow title={t('Plan my days')} description={t('Off: nothing is sent and nothing runs. A day can still be planned by hand from the widget.')}
            checked={s.enabled} onCheckedChange={switchOn} />
        </SettingRows>
      </Card>
      {s.enabled && (
        <>
          <Card>
            <CardHeader title={t('Planning time')} description={t('When “Plan your day” arrives on each day. A day that is off can still be planned by hand.')} />
            <SettingRows>
              {days.map((day, i) => (
                <SettingRow key={i} title={names[i]}
                  control={
                    <div className="flex items-center gap-3">
                      <Input type="time" className="w-auto" value={day.time} disabled={!day.on} aria-label={t('Planning time on {day}', { day: names[i] })}
                        onChange={(e) => e.target.value && set({ days: days.map((d, j) => (j === i ? { ...d, time: e.target.value } : d)) })} />
                      <Switch checked={day.on} label={t('Plan on {day}', { day: names[i] })}
                        onChange={(on) => set({ days: days.map((d, j) => (j === i ? { ...d, on } : d)) })} />
                    </div>
                  } />
              ))}
            </SettingRows>
          </Card>
          <Card>
            <CardHeader title={t('Upcoming changes')} description={t('One-off changes for days that break the weekly pattern: another time, or no prompt at all.')} />
            <CardBody className="flex flex-col gap-2">
              <OverrideList empty={t('None: the weekly times apply.')} />
              <Button size="sm" variant="secondary" className="self-start" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setChanging(true)}>
                {t('Add a change')}
              </Button>
            </CardBody>
          </Card>
          <ScheduleChangeDialog key={changeKey} open={changing} onOpenChange={(o) => { setChanging(o); if (!o) setChangeKey((k) => k + 1) }} />
          <Card>
            <CardHeader title={t('Evening and week')} />
            <SettingRows>
              <SettingRow title={t('Evening log')} description={t('Adds what was done, what wasn’t and your focus time to the day document.')}
                control={<Input type="time" className="w-auto" value={s.log_time} aria-label={t('Evening log')}
                  onChange={(e) => e.target.value && set({ log_time: e.target.value })} />} />
              <SettingRow title={t('Weekly summary on Sundays')} description={t('A short review of the week, with one honest observation.')}
                checked={s.weekly} onCheckedChange={(weekly) => set({ weekly })} />
              {s.weekly && (
                <SettingRow title={t('Weekly summary time')}
                  control={<Input type="time" className="w-auto" value={s.weekly_time} aria-label={t('Weekly summary time')}
                    onChange={(e) => e.target.value && set({ weekly_time: e.target.value })} />} />
              )}
            </SettingRows>
          </Card>
          <DraftSettings s={s} set={set} />
          <Card>
            <CardHeader title={t('Planning')} />
            <SettingRows>
              <SettingRow title={t('Reminder before timed tasks')}
                control={
                  <Select className="w-40" aria-label={t('Reminder before timed tasks')} value={String(s.remind_minutes)}
                    onValueChange={(v) => set({ remind_minutes: Number(v) })}
                    options={[0, 5, 10, 15, 30].map((m) => ({ value: String(m), label: m ? t('{count} min before', { count: m }) : t('At the start') }))} />
                } />
              <SettingRow title={t('Model')} description={t('The runs are logged with their tokens and cost like other automations, within the same limits.')}
                control={
                  <Select className="w-56" aria-label={t('Model')} value={s.model_id ?? ''}
                    onValueChange={(v) => set({ model_id: v || null })}
                    options={[{ value: '', label: t('The automation model') }, ...usable.map((m) => ({ value: m.id, label: m.display_name }))]} />
                } />
              <SettingRow title={t('Instructions document')} description={t('The planning agent reads it first: a timetable, how you like your days.')}
                control={
                  <Select className="w-56" aria-label={t('Instructions document')} value={s.instructions_document_id ?? ''}
                    onValueChange={(v) => set({ instructions_document_id: v || null })}
                    options={[{ value: '', label: t('None') }, ...docs.map((d) => ({ value: d.id, label: d.title || d.path }))]} />
                } />
            </SettingRows>
          </Card>
        </>
      )}
    </div>
  )
}
