import { create } from 'zustand'
import type { AlertTone } from './alerts'

/**
 * The plugins' states in the Dynamic Island (docs/specs/27-plugin-platform-gaps.md §2), by
 * plugin id: what `island.set` asked for, as the server sent it (on load, then as
 * `plugin.island` events). Declarative and plain text: the Island draws it in its own style.
 * A state leaves the store when it expires or the plugin clears it.
 */
export interface PluginIslandState {
  icon: string | null
  text: string
  badge: string | null
  progress: number | null
  tone: AlertTone
  /** Epoch ms. */
  updatedAt: number
  expiresAt: number
}

/** A state as the server sends it. */
export interface PluginIslandStateIn {
  icon?: string | null
  text: string
  badge?: string | null
  progress?: number | null
  tone?: string | null
  updated_at: string
  expires_at: string
}

const TONES: readonly AlertTone[] = ['accent', 'success', 'info', 'warning', 'error']

export const useIslandPlugins = create<{ states: Record<string, PluginIslandState> }>(() => ({ states: {} }))

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** Sets (or, with null, clears) a plugin's state. */
export function setPluginIslandState(plugin: string, input: PluginIslandStateIn | null): void {
  const old = timers.get(plugin)
  if (old) clearTimeout(old)
  timers.delete(plugin)
  const expiresAt = input ? Date.parse(input.expires_at) : 0
  if (!input || !(expiresAt > Date.now())) {
    useIslandPlugins.setState((s) => {
      const { [plugin]: _gone, ...rest } = s.states
      return { states: rest }
    })
    return
  }
  const state: PluginIslandState = {
    icon: input.icon ?? null,
    text: String(input.text).slice(0, 40),
    badge: input.badge ?? null,
    progress: typeof input.progress === 'number' ? Math.min(1, Math.max(0, input.progress)) : null,
    tone: TONES.find((t) => t === input.tone) ?? 'accent',
    updatedAt: Date.parse(input.updated_at) || Date.now(),
    expiresAt,
  }
  useIslandPlugins.setState((s) => ({ states: { ...s.states, [plugin]: state } }))
  timers.set(plugin, setTimeout(() => setPluginIslandState(plugin, null), Math.min(expiresAt - Date.now(), 2 ** 31 - 1)))
}
