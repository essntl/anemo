/**
 * Plugins' Home widgets (`home.widget`, docs/specs/27-plugin-platform-gaps.md §1).
 *
 * A plugin widget sits in Home's grid like the built-in ones: it is placed, resized and
 * hidden there, and saved with the Home layout (features/home/layout.ts names it
 * `plugin:<plugin id>/<ui id>`). The frame fills the widget's card and gets
 *
 *  - `context: {widget: {w, h, px: {width, height}}}` (slots and pixels), and
 *    `context.changed` whenever that changes (a resize, a narrower window);
 *  - `widget.visible` (`{visible}`) when the widget scrolls out of sight or the tab is hidden,
 *    and back, so it can stop polling meanwhile. It starts visible.
 *
 * A frame that fails shows PluginFrame's error card with the plugin's name; a bug in this
 * component itself is caught here too, so a plugin never breaks Home.
 */
import { Component, type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { t } from '@/lib/i18n'
import type { WidgetLayout } from '@/features/home/layout'
import { PluginFrame } from './host/PluginFrame'
import { framePlugin, homeWidgetId, pagesOf, usePluginUis } from './slotData'
import type { ContributionUi } from './types'

/** Measures the box and watches whether it can be seen (on screen, the tab not hidden). */
function useWidgetBox() {
  const ref = useRef<HTMLDivElement>(null)
  const [px, setPx] = useState({ width: 0, height: 0 })
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => {
      const width = Math.round(el.clientWidth)
      const height = Math.round(el.clientHeight)
      setPx((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    sizes?.observe(el)
    let onScreen = true
    const update = () => setVisible(onScreen && document.visibilityState !== 'hidden')
    const seen = typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting)
          update()
        })
    seen?.observe(el)
    document.addEventListener('visibilitychange', update)
    return () => {
      sizes?.disconnect()
      seen?.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  return { ref, px, visible }
}

export function PluginHomeWidget({ ui, item }: { ui: ContributionUi; item: WidgetLayout }) {
  return (
    <WidgetBoundary name={ui.plugin_name}>
      <WidgetFrame ui={ui} item={item} />
    </WidgetBoundary>
  )
}

function WidgetFrame({ ui, item }: { ui: ContributionUi; item: WidgetLayout }) {
  const all = usePluginUis()
  const { ref, px, visible } = useWidgetBox()
  const context = useMemo(() => ({ widget: { w: item.w, h: item.h, px } }), [item.w, item.h, px])
  // The frame's own emitter (set once it has started) and the last state it was told.
  const emit = useRef<((event: string, data: unknown) => void) | null>(null)
  const told = useRef(true)
  useEffect(() => {
    if (told.current === visible) return
    told.current = visible
    emit.current?.('widget.visible', { visible })
  }, [visible])
  return (
    <div ref={ref} data-plugin-widget={homeWidgetId(ui)} className="relative min-h-0 flex-1 overflow-hidden rounded-card">
      <PluginFrame plugin={framePlugin(ui)} ui={ui.id} slot="home.widget" permissions={ui.permissions} pages={pagesOf(all, ui.plugin)}
        context={context} active fill title={ui.title ?? ui.plugin_name} className="absolute inset-0"
        events={(send) => {
          emit.current = send
          return () => {
            emit.current = null
          }
        }} />
    </div>
  )
}

/** Keeps a plugin widget's own failure inside its card. */
class WidgetBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <WidgetError name={this.props.name} />
  }
}

function WidgetError({ name }: { name: string }) {
  return (
    <div role="status" className="flex flex-1 items-start gap-2 p-3 text-[12.5px] text-muted">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
      <span>{t('{name} couldn’t be shown.', { name })}</span>
    </div>
  )
}
