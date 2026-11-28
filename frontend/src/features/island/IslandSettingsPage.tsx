/**
 * Settings > Island: which plugins may show an activity in the Dynamic Island (spec 27 §2).
 * Every plugin with an `island` UI has a switch; a muted plugin's state isn't shown and its
 * alerts are dropped (by the server too). Saved at once (settings section `island`).
 */
import { errorMessage } from '@/api/client'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { SettingRow, SettingRows } from '@/components/ui/SettingRow'
import { toast } from '@/components/ui/toast'
import { usePluginUis } from '@/features/plugins/slotData'
import { t } from '@/lib/i18n'
import { useSaveSection, useSettings } from '@/features/settings/api'

export function IslandSettingsPage() {
  const settings = useSettings()
  const save = useSaveSection('island')
  const muted = settings.data?.island?.muted_plugins ?? []
  const activities = usePluginUis().filter((u) => u.slot === 'island')

  const setOn = (plugin: string, on: boolean) => {
    const next = on ? muted.filter((p) => p !== plugin) : [...new Set([...muted, plugin])]
    save.mutate({ muted_plugins: next }, { onError: (err) => toast({ message: errorMessage(err), level: 'error' }) })
  }

  return (
    <Card>
      <CardHeader title={t('Plugins in the Island')}
        description={t('Plugins can show a short status in the Dynamic Island and flash a brief alert, never with a sound and at most once a minute. A running timer or music comes first.')} />
      <CardBody>
        {activities.length === 0 ? (
          <p className="text-[13px] text-muted">{t('No plugin you have switched on shows anything in the Island.')}</p>
        ) : (
          <SettingRows>
            {activities.map((ui) => (
              <SettingRow key={ui.plugin} title={ui.title ?? ui.plugin_name} description={ui.plugin_name}
                checked={!muted.includes(ui.plugin)} onCheckedChange={(on) => setOn(ui.plugin, on)} />
            ))}
          </SettingRows>
        )}
      </CardBody>
    </Card>
  )
}
