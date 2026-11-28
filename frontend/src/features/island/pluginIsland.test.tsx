import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { contributionsKey } from '@/features/plugins/api'
import { pluginIslandAlert } from '@/features/plugins/islandActivities'
import type { ContributionUi } from '@/features/plugins/types'
import { settingsKey } from '@/features/settings/api'
import { contributionsOut, mockApi, renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import { useIslandAlerts } from './alerts'
import { Island } from './Island'
import { setPluginIslandState, useIslandPlugins } from './pluginActivityStore'

/* Plugins in the Dynamic Island (spec 27 §2): a plugin's declarative state in the closed
 * Island, its view when opened, muting, expiry, and its alerts (dropped when muted). */

const ui: ContributionUi = {
  plugin: 'artem.ruter', plugin_name: 'Ruter', icon_url: null, version: '1.0.0', permissions: [],
  id: 'island', slot: 'island', title: 'Departures', icon: 'bus', objects: null, fence: null, height: null,
  entry: 'ui/island.html', sizes: null,
}

const inAMinute = () => new Date(Date.now() + 60_000).toISOString()
const state = (text: string) => ({ text, icon: 'bus', badge: '3', tone: 'info', updated_at: new Date().toISOString(), expires_at: inAMinute() })

function routes(muted: string[] = []) {
  return {
    'GET /api/plugins/contributions': () => contributionsOut({ ui: [ui] }),
    'GET /api/plugins/island': () => ({ activities: [{ plugin: ui.plugin, ui: 'island', state: state('31 → Tøyen 3 min') }] }),
    'GET /api/settings': () => ({ island: { muted_plugins: muted } }),
  }
}

describe('plugins in the Island', () => {
  beforeEach(() => {
    stubMatchMedia()
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    useIslandPlugins.setState({ states: {} })
    useIslandAlerts.setState({ current: null, queue: [] })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows a plugin state, drawn by the Island, and its view when opened', async () => {
    mockApi(routes())
    renderWithProviders(<Island />)
    const island = await screen.findByTestId('island')
    await waitFor(() => expect(island).toHaveTextContent('31 → Tøyen 3 min'))
    expect(island.querySelector('iframe')).toBeNull() // no plugin HTML in the closed Island
    await userEvent.click(screen.getByRole('button', { name: /Departures: 31 → Tøyen 3 min/ }))
    const frame = await screen.findByTitle('Departures')
    expect(frame.tagName).toBe('IFRAME')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  })

  it('hides a muted plugin, and a state that was cleared', async () => {
    mockApi(routes([ui.plugin]))
    renderWithProviders(<Island />)
    await waitFor(() => expect(useIslandPlugins.getState().states[ui.plugin]).toBeDefined())
    expect(screen.queryByTestId('island')).toBeNull()
    act(() => setPluginIslandState(ui.plugin, null))
    expect(useIslandPlugins.getState().states[ui.plugin]).toBeUndefined()
  })

  it('drops a state that has expired', () => {
    setPluginIslandState(ui.plugin, { ...state('old'), expires_at: new Date(Date.now() - 1000).toISOString() })
    expect(useIslandPlugins.getState().states[ui.plugin]).toBeUndefined()
  })

  it('shows a plugin alert with its name, unless the plugin is muted', () => {
    const qc = new QueryClient()
    qc.setQueryData(contributionsKey, contributionsOut({ ui: [ui] }))
    qc.setQueryData(settingsKey, { island: { muted_plugins: [] } })
    pluginIslandAlert(qc, { plugin: ui.plugin, text: 'Bus in 3 min', icon: 'bus', tone: 'info' })
    expect(useIslandAlerts.getState().current).toMatchObject({ title: 'Bus in 3 min', body: 'Ruter', tone: 'info', deferrable: true })

    useIslandAlerts.setState({ current: null, queue: [] })
    qc.setQueryData(settingsKey, { island: { muted_plugins: [ui.plugin] } })
    pluginIslandAlert(qc, { plugin: ui.plugin, text: 'Bus in 2 min' })
    expect(useIslandAlerts.getState().current).toBeNull()
    // A plugin without an island UI (or switched off) can't alert at all.
    pluginIslandAlert(qc, { plugin: 'artem.other', text: 'Hi' })
    expect(useIslandAlerts.getState().current).toBeNull()
  })
})
