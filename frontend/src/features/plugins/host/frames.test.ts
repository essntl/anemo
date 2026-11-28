import { describe, expect, it, vi } from 'vitest'
import { deliverServerEvent, registerFrame } from './frames'

/* Server events for a plugin's frames (spec 27 §4): only that plugin's open frames hear them. */
describe('server events for plugin frames', () => {
  it('reaches every open frame of the plugin and no other plugin', () => {
    const widget = { pluginId: 'artem.ruter', ui: 'widget', emit: vi.fn() }
    const island = { pluginId: 'artem.ruter', ui: 'island', emit: vi.fn() }
    const other = { pluginId: 'artem.other', ui: 'panel', emit: vi.fn() }
    const stops = [widget, island, other].map(registerFrame)
    deliverServerEvent('artem.ruter', 'plugin.event', { event: 'unread', data: { unread: 3 } })
    deliverServerEvent('artem.ruter', 'storage.changed', { key: 'unread' })
    expect(widget.emit).toHaveBeenCalledWith('plugin.event', { event: 'unread', data: { unread: 3 } })
    expect(island.emit).toHaveBeenCalledWith('storage.changed', { key: 'unread' })
    expect(other.emit).not.toHaveBeenCalled()
    stops.forEach((stop) => stop())
    deliverServerEvent('artem.ruter', 'plugin.event', { event: 'x', data: null })
    expect(widget.emit).toHaveBeenCalledTimes(2)
  })
})
