import { Card } from '@/components/ui/Card'
import { Select } from '@/components/ui/Select'
import { SettingRow } from '@/components/ui/SettingRow'
import { type CodeEffort, type CodeModel, type CodeSubagentModel, useCodeDevices, useOpenCodeModels } from '@/features/code/api'
import { CodeOptionFields } from '@/features/code/CodeOptionFields'
import { useSaveSection, useSettings } from '@/features/settings/api'
import { t } from '@/lib/i18n'

/**
 * Coding engines on the computers (Claude Code, Antigravity & OpenCode): default coding engine,
 * Auto continue for jobs that stop at the usage limit (code-sessions.md §16), and each
 * computer's defaults for the jobs Anemo starts there (spec 45 §3).
 */
export function DeviceCodeCard() {
  const settings = useSettings()
  const save = useSaveSection('code')
  const devices = useCodeDevices().data ?? []
  const openCodeDevices = devices.filter((d) => !d.online || (d.opencode_supported && d.engines_known && d.engines?.includes('opencode')))
  const openCodeModels = useOpenCodeModels(null, openCodeDevices.length > 0)
  const code = settings.data?.code
  if (!code) return null
  const defaults = code.defaults ?? {}
  const agyDefaults = code.agy_defaults ?? {}
  const openCodeDefaults = code.opencode_defaults ?? {}
  const setDefault = (deviceId: string, change: Partial<NonNullable<typeof defaults[string]>>) => {
    const current = defaults[deviceId] ?? { model: '', effort: '', subagent_model: '' }
    save.mutate({ ...code, defaults: { ...defaults, [deviceId]: { ...current, ...change } } })
  }
  const setAgyDefault = (deviceId: string, change: Partial<NonNullable<typeof agyDefaults[string]>>) => {
    const current = agyDefaults[deviceId] ?? { model: '', effort: '', subagent_model: '' }
    save.mutate({ ...code, agy_defaults: { ...agyDefaults, [deviceId]: { ...current, ...change } } })
  }
  const setOpenCodeDefault = (deviceId: string, change: Partial<NonNullable<typeof openCodeDefaults[string]>>) => {
    const current = openCodeDefaults[deviceId] ?? { model: '', effort: '', subagent_model: '' }
    save.mutate({ ...code, opencode_defaults: { ...openCodeDefaults, [deviceId]: { ...current, ...change } } })
  }
  const agyDevices = devices.filter((d) => !d.online || (d.engines_known && d.engines?.includes('antigravity')))
  return (
    <Card>
      <SettingRow heading title={t('Coding engines')}
        description={t('Default coding assistant for the Code page and new jobs. You can switch between Claude Code, Antigravity and OpenCode on the Code page at any time.')}>
        <div className="mt-2 max-w-xs">
          <Select
            aria-label={t('Default coding engine')}
            value={code.engine ?? ''}
            disabled={save.isPending}
            onValueChange={(v) => save.mutate({ ...code, engine: v as '' | 'claude' | 'antigravity' | 'opencode' })}
            options={[
              { value: '', label: t('Ask on first visit') },
              { value: 'claude', label: 'Claude Code' },
              { value: 'antigravity', label: 'Antigravity' },
              { value: 'opencode', label: 'OpenCode' },
            ]}
          />
        </div>
      </SettingRow>
      <SettingRow title={t('Auto continue Claude Code jobs')}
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
      {agyDevices.length > 0 && (
        <SettingRow title={t('Defaults for Antigravity jobs')}
          description={t('Model and effort for Antigravity jobs started on each computer. Default: Antigravity’s own setting there.')}>
          <div className="mt-2 space-y-4">
            {agyDevices.map((d) => {
              const mine = agyDefaults[d.id]
              return (
                <div key={d.id} data-testid="code-device-agy-defaults" className="space-y-1.5">
                  <p className="min-w-0 truncate text-sm font-medium">{d.name}</p>
                  <CodeOptionFields engine="antigravity" disabled={save.isPending}
                    model={(mine?.model ?? '') as '' | CodeModel} onModel={(model) => setAgyDefault(d.id, { model })}
                    effort={(mine?.effort ?? '') as '' | CodeEffort} onEffort={(effort) => setAgyDefault(d.id, { effort })}
                    subagents="" onSubagents={() => undefined}
                    options={d.options || !d.online} deviceName={d.name} />
                </div>
              )
            })}
          </div>
        </SettingRow>
      )}
      {openCodeDevices.length > 0 && (
        <SettingRow title={t('Defaults for OpenCode jobs')}
          description={t('Model and effort for OpenCode jobs started on each computer. Default: OpenCode’s own setting there.')}>
          <div className="mt-2 space-y-4">
            {openCodeDevices.map((d) => {
              const mine = openCodeDefaults[d.id]
              return (
                <div key={d.id} data-testid="code-device-opencode-defaults" className="space-y-1.5">
                  <p className="min-w-0 truncate text-sm font-medium">{d.name}</p>
                  <CodeOptionFields engine="opencode" disabled={save.isPending}
                    model={(mine?.model ?? '') as '' | CodeModel} onModel={(model) => setOpenCodeDefault(d.id, { model })}
                    effort={(mine?.effort ?? '') as '' | CodeEffort} onEffort={(effort) => setOpenCodeDefault(d.id, { effort })}
                    subagents="" onSubagents={() => undefined}
                    options={d.options || !d.online} deviceName={d.name}
                    openCodeModels={openCodeModels.data} openCodeModelsLoading={openCodeModels.isFetching}
                    commitCustomOnBlur />
                </div>
              )
            })}
          </div>
        </SettingRow>
      )}
    </Card>
  )
}
