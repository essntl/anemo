import { Card } from '@/components/ui/Card'
import { SettingRow } from '@/components/ui/SettingRow'
import { type CodeEffort, type CodeModel, type CodeSubagentModel, useCodeDevices } from '@/features/code/api'
import { CodeOptionFields } from '@/features/code/CodeOptionFields'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { t } from '@/lib/i18n'

/**
 * Claude Code on the computers: Auto continue for jobs that stop at the usage limit
 * (code-sessions.md §16), and each computer's defaults for the jobs Anemo starts there
 * (spec 45 §3: model, effort, sub-agents' model; "Default" is Claude Code's own setting).
 */
export function DeviceCodeCard() {
  const settings = useSettings()
  const save = useSaveSection('code')
  const devices = useCodeDevices().data ?? []
  const code = settings.data?.code
  if (!code) return null
  const defaults = code.defaults ?? {}
  const setDefault = (deviceId: string, change: Partial<NonNullable<typeof defaults[string]>>) => {
    const current = defaults[deviceId] ?? { model: '', effort: '', subagent_model: '' }
    save.mutate({ ...code, defaults: { ...defaults, [deviceId]: { ...current, ...change } } })
  }
  return (
    <Card>
      <SettingRow heading title={t('Auto continue Claude Code jobs')}
        description={t('A job that stops at your Claude subscription’s usage limit resumes its session by itself a few minutes after the limit resets, at most three times in a row. Each job’s “Limit reached” panel can turn it on or off.')}
        checked={code.auto_continue} disabled={save.isPending}
        onCheckedChange={(auto_continue) => save.mutate({ ...code, auto_continue })} />
      {devices.length > 0 && (
        <SettingRow title={t('Defaults for new jobs')}
          description={t('What a job Anemo starts on each computer runs with, unless you choose otherwise. Default: Claude Code’s own setting there.')}>
          <div className="mt-2 space-y-4">
            {devices.map((d) => {
              const mine = defaults[d.id]
              return (
                <div key={d.id} data-testid="code-device-defaults" className="space-y-1.5">
                  <p className="min-w-0 truncate text-sm font-medium">{d.name}</p>
                  <CodeOptionFields disabled={save.isPending}
                    model={(mine?.model ?? '') as '' | CodeModel} onModel={(model) => setDefault(d.id, { model })}
                    effort={(mine?.effort ?? '') as '' | CodeEffort} onEffort={(effort) => setDefault(d.id, { effort })}
                    subagents={(mine?.subagent_model ?? '') as '' | CodeSubagentModel}
                    onSubagents={(subagent_model) => setDefault(d.id, { subagent_model })}
                    // Offline: what it takes isn't known now; the fields are still offered.
                    options={d.options || !d.online} deviceName={d.name} />
                </div>
              )
            })}
          </div>
        </SettingRow>
      )}
    </Card>
  )
}
