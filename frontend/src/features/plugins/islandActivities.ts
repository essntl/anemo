/**
 * Plugins in the Dynamic Island (`island` UIs, docs/specs/27-plugin-platform-gaps.md §2):
 * which activities the Island may show now, and the plugins' brief alerts.
 *
 * An activity shows when its plugin is enabled and approved (it is in the contributions),
 * the user hasn't muted it (Settings > Island) and it has an unexpired state. Alerts are
 * visual only (the Island never plays a sound), wait while the user focuses, and are dropped
 * for a muted plugin (the server drops them too and allows one a minute).
 */
import { useEffect, useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { type AllSettings, settingsKey, useSettings } from '@/features/settings/api'
import { islandAlert, type AlertTone } from '@/features/island/alerts'
import { type PluginIslandState, type PluginIslandStateIn, setPluginIslandState, useIslandPlugins } from '@/features/island/pluginActivityStore'
import { contributionsKey, usePluginIslandStates } from './api'
import { usePluginUis } from './slotData'
import type { ContributionUi, PluginContributionsOut } from './types'

export interface IslandActivity {
  plugin: string
  ui: ContributionUi
  state: PluginIslandState
}

const NONE: string[] = []

/** The plugins muted in Settings > Island. */
export function useMutedIslandPlugins(): string[] {
  return useSettings().data?.island?.muted_plugins ?? NONE
}

/** The activities the Island may show, the newest first. Loads the states once per tab. */
export function usePluginIslandActivities(): IslandActivity[] {
  const loaded = usePluginIslandStates().data
  useEffect(() => {
    for (const a of loaded?.activities ?? []) setPluginIslandState(a.plugin, a.state as PluginIslandStateIn)
  }, [loaded])
  const uis = usePluginUis()
  const muted = useMutedIslandPlugins()
  const states = useIslandPlugins((s) => s.states)
  return useMemo(() => {
    const out: IslandActivity[] = []
    for (const ui of uis) {
      if (ui.slot !== 'island' || muted.includes(ui.plugin)) continue
      const state = states[ui.plugin]
      if (state) out.push({ plugin: ui.plugin, ui, state })
    }
    return out.sort((a, b) => b.state.updatedAt - a.state.updatedAt)
  }, [uis, muted, states])
}

const TONES: readonly AlertTone[] = ['accent', 'success', 'info', 'warning', 'error']

/** A plugin's `plugin.island.alert` event: shown in the Island, unless the plugin is muted or off. */
export function pluginIslandAlert(qc: QueryClient, data: { plugin?: unknown; text?: unknown; icon?: unknown; tone?: unknown }): void {
  if (typeof data.plugin !== 'string' || typeof data.text !== 'string' || !data.text.trim()) return
  const contributions = qc.getQueryData<PluginContributionsOut>(contributionsKey)
  const ui = contributions && !contributions.disabled_all
    ? contributions.ui.find((u) => u.plugin === data.plugin && u.slot === 'island')
    : undefined
  if (!ui) return
  const muted = qc.getQueryData<AllSettings>(settingsKey)?.island?.muted_plugins ?? []
  if (muted.includes(ui.plugin)) return
  islandAlert({
    title: data.text.slice(0, 80),
    body: ui.plugin_name,
    tone: TONES.find((t) => t === data.tone) ?? 'accent',
    plugin: { icon: typeof data.icon === 'string' ? data.icon : ui.icon, iconUrl: ui.icon_url },
    key: `plugin:${ui.plugin}`,
    deferrable: true,
    duration: 4000,
  })
}
