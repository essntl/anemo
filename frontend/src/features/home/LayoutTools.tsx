import { useState } from 'react'
import { EyeOff, GripVertical, LayoutGrid, Plus } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { t } from '@/lib/i18n'
import { STARTERS, starterLayout, type WidgetId, type WidgetLayout } from './layout'

/** Shared by the regular and free grids. Keep the editor clear until the user
 * asks for a widget or wants to compare starter layouts. */
export function LayoutTools({ layout, defaults, available, nameOf, onShow, onApply }: {
  layout: WidgetLayout[]
  defaults: WidgetLayout[]
  available: (item: WidgetLayout) => boolean
  nameOf: (id: WidgetId) => string
  onShow: (id: WidgetId) => void
  onApply: (next: WidgetLayout[]) => void
}) {
  const [panel, setPanel] = useState<'add' | 'layouts' | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const hidden = layout.filter((w) => w.hidden && available(w))
  const choices = [
    ...STARTERS.map(({ name, widgets }) => ({ name: t(name), items: starterLayout(layout, widgets) })),
    { name: t('Reset layout'), items: defaults },
  ]
  const close = () => setPanel(null)
  const add = (id: WidgetId) => {
    onShow(id)
    close()
    // The widget may have returned to a saved position well below the fold.
    requestAnimationFrame(() => {
      const frame = Array.from(document.querySelectorAll<HTMLElement>('[data-widget]')).find((widget) => widget.dataset.widget === id)
      frame?.scrollIntoView?.({ block: 'nearest' })
    })
  }
  return (
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('Home layout')}>
      <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setPanel('add')}>{t('Add a widget')}</Button>
      <Button size="sm" icon={<LayoutGrid className="size-4" />} onClick={() => {
        setSelected(null)
        setPanel('layouts')
      }}>{t('Starter layouts')}</Button>
      <Dialog open={panel === 'add'} onOpenChange={close} title={t('Add a widget')}>
        {hidden.length === 0 ? (
          <p className="text-sm text-muted">{t('Every widget is on the page. Hide one with its eye button.')}</p>
        ) : (
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {hidden.map((w) => (
              <button type="button" key={w.id} className="press-row flex min-h-11 items-center gap-2 rounded-control px-2 text-left text-base"
                onClick={() => add(w.id)}>
                <Plus className="size-4 shrink-0" aria-hidden /> <span className="wrap-anywhere">{nameOf(w.id)}</span>
              </button>
            ))}
          </div>
        )}
      </Dialog>
      <Dialog open={panel === 'layouts'} onOpenChange={close} title={t('Starter layouts')}
        description={t('This replaces the widget order and visibility for this screen size.')}
        className="md:w-[min(92vw,540px)]"
        footer={
          <>
            <Button variant="ghost" onClick={close}>{t('Cancel')}</Button>
            <Button variant="primary" disabled={selected === null} onClick={() => {
              if (selected !== null) onApply(choices[selected].items)
              close()
            }}>{t('Apply')}</Button>
          </>
        }>
        <div className="grid max-h-[46dvh] gap-1 overflow-y-auto overscroll-contain" role="radiogroup" aria-label={t('Starter layouts')}>
          {choices.map(({ name, items }, i) => {
            const visible = items.filter((w) => !w.hidden && available(w))
            return (
              <label key={name} className="press-row flex cursor-pointer items-start gap-3 rounded-control p-3 has-checked:bg-surface-2">
                <input type="radio" name="home-starter" className="mt-1 shrink-0" aria-label={name}
                  checked={selected === i} onChange={() => setSelected(i)} />
                <span className="min-w-0">
                  <span className="block text-base font-semibold">{name}</span>
                  <span className="mt-1 block text-sm text-muted">{visible.map((w) => nameOf(w.id)).join(' · ')}</span>
                </span>
              </label>
            )
          })}
        </div>
      </Dialog>
    </div>
  )
}

/** Reserve a row for editing so controls never cover the widget preview. */
export function WidgetControls({ name, width, height, onHide }: {
  name: string
  width: number
  height: number
  onHide: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-t border-border px-2 py-1 pr-9">
      <span data-grip title={t('Drag to move')} aria-hidden
        className="relative flex h-7 flex-1 cursor-grab touch-none items-center gap-2 px-1 text-xs font-medium tabular-nums text-muted active:cursor-grabbing pointer-coarse:h-10">
        <GripVertical className="size-4" /> {width} × {height}
      </span>
      <button type="button" data-no-drag aria-label={t('Hide {name}', { name })} title={t('Hide')} onClick={onHide}
        className="press-row relative grid size-7 place-items-center rounded-lg text-muted hover:text-text pointer-coarse:size-10">
        <EyeOff className="size-4" />
      </button>
    </div>
  )
}
