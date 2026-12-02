/**
 * Settings → Day plan → Hours and blocks (docs/specs/36-planning.md): what the draft without
 * Anemo plans in. The working hours, the focus hours that the important tasks get first, the
 * longest block of one task and the break after each block.
 */
import { Card, CardHeader } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { formatDuration } from '@/lib/format'
import { t } from '@/lib/i18n'
import type { DayPlanSettings } from './api'

function Range({ label, start, end, onChange }: { label: string; start: string; end: string; onChange: (start: string, end: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="time" className="w-auto" value={start} aria-label={t('{label}: from', { label })}
        onChange={(e) => onChange(e.target.value, end)} />
      <span aria-hidden className="text-muted">–</span>
      <Input type="time" className="w-auto" value={end} aria-label={t('{label}: to', { label })}
        onChange={(e) => onChange(start, e.target.value)} />
    </div>
  )
}

const minutes = (m: number) => ({ value: String(m), label: formatDuration(m * 60) })

export function DraftSettings({ s, set }: { s: DayPlanSettings; set: (patch: Partial<DayPlanSettings>) => void }) {
  const work = { start: s.work_start ?? '09:00', end: s.work_end ?? '17:00' }
  const focusOn = Boolean(s.focus_start && s.focus_end)
  return (
    <Card>
      <CardHeader title={t('Hours and blocks')}
        description={t('“Draft without Anemo” fits your tasks into these hours around your calendar, by deadline, priority and estimate.')} />
      <SettingRows>
        <SettingRow title={t('Working hours')}
          control={<Range label={t('Working hours')} start={work.start} end={work.end}
            onChange={(start, end) => start && end && start < end && set({ work_start: start, work_end: end })} />} />
        <SettingRow title={t('Focus hours')} description={t('Important tasks go here first.')}
          checked={focusOn} onCheckedChange={(on) => set(on ? { focus_start: '09:00', focus_end: '12:00' } : { focus_start: null, focus_end: null })} />
        {focusOn && (
          <SettingRow title={t('Focus hours')}
            control={<Range label={t('Focus hours')} start={s.focus_start ?? ''} end={s.focus_end ?? ''}
              onChange={(start, end) => start && end && start < end && set({ focus_start: start, focus_end: end })} />} />
        )}
        <SettingRow title={t('Longest block')} description={t('A longer task gets one block a day.')}
          control={<Select className="w-40" aria-label={t('Longest block')} value={String(s.max_block_minutes ?? 90)}
            onValueChange={(v) => set({ max_block_minutes: Number(v) })} options={[30, 45, 60, 90, 120, 180].map(minutes)} />} />
        <SettingRow title={t('Break after a block')}
          control={<Select className="w-40" aria-label={t('Break after a block')} value={String(s.break_minutes ?? 10)}
            onValueChange={(v) => set({ break_minutes: Number(v) })}
            options={[{ value: '0', label: t('None') }, ...[5, 10, 15, 20, 30].map(minutes)]} />} />
      </SettingRows>
    </Card>
  )
}
