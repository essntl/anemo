import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeLayout, widgetName } from '@/features/home/layout'
import { WidgetGrid } from '@/features/home/WidgetGrid'
import { contributionsOut, mockApi, renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import { PluginHomeWidget } from './homeWidgets'
import { homeWidgetId, usePluginHomeWidgets } from './slotData'
import type { ContributionUi } from './types'

/* A plugin's Home widget (spec 27 §1): it is drawn in its card as a sandboxed frame, offered
 * in "Add a widget" by its title. */

const ui: ContributionUi = {
  plugin: 'artem.ruter', plugin_name: 'Ruter', icon_url: null, version: '1.0.0', permissions: ['network:api.entur.io'],
  id: 'departures', slot: 'home.widget', title: 'Next departures', icon: 'bus', objects: null, fence: null, height: null,
  entry: 'ui/widget.html', sizes: { min: [1, 1], default: [2, 1], max: [3, 2] },
}

function Tray() {
  const { widgets } = usePluginHomeWidgets()
  const layout = normalizeLayout([], widgets)
  return (
    <WidgetGrid layout={layout} editing shown={() => true} nameOf={(id) => widgetName(id, widgets)}
      actions={{ move: () => {}, resize: () => {}, setHidden: () => {} }} render={() => null} />
  )
}

describe('plugin Home widgets', () => {
  beforeEach(() => stubMatchMedia())
  afterEach(() => vi.unstubAllGlobals())

  it('draws the widget as a sandboxed frame filling its card', async () => {
    mockApi({ 'GET /api/plugins/contributions': () => contributionsOut({ ui: [ui] }) })
    const item = { id: homeWidgetId(ui), w: 2, h: 1 }
    renderWithProviders(<div className="flex"><PluginHomeWidget ui={ui} item={item} /></div>)
    const frame = await screen.findByTitle('Next departures')
    expect(frame.tagName).toBe('IFRAME')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame.closest('[data-plugin-widget]')).toHaveAttribute('data-plugin-widget', 'plugin:artem.ruter/departures')
  })

  it('waits in "Add a widget" under its title until it is put on Home', async () => {
    mockApi({ 'GET /api/plugins/contributions': () => contributionsOut({ ui: [ui] }) })
    renderWithProviders(<Tray />)
    const add = await screen.findByRole('button', { name: 'Next departures' })
    await userEvent.click(add)
    expect(add).toBeInTheDocument()
  })
})
