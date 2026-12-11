import { useLocation } from 'react-router'
import * as RadixDialog from '@radix-ui/react-dialog'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'
import { PLACE_PANELS, panelBesidePage, placeAt } from './placePanels'
import { useSidebar } from './sidebarStore'

/**
 * The current place's panel, right of the rail (placePanels.tsx says which places have
 * one). From 1024px up it sits beside the page, 260px wide (280px from 1280px) and can be
 * hidden (Ctrl+\). Below that (a tablet upright) the page has the room: the panel slides
 * over it as a drawer when the place's rail item is tapped again.
 */
export function ContextPanel() {
  const { pathname } = useLocation()
  const place = placeAt(pathname)
  const Panel = place && PLACE_PANELS[place]
  const { device, wide } = useDeviceClass()
  const compact = useSidebar((s) => s.compactRail)
  const collapsed = useSidebar((s) => s.collapsed)
  const drawer = useSidebar((s) => s.drawer)
  const setDrawer = useSidebar((s) => s.setDrawer)
  if (!Panel || device === 'phone') return null
  // All chats is itself the list. Only show its panel on request, as a drawer.
  if (panelBesidePage(wide, pathname)) {
    if (collapsed) return null
    return (
      <aside data-testid="context-panel" className={cn('glass flex h-full shrink-0 flex-col border-r border-border bg-surface', device === 'desktop' ? 'w-70' : 'w-65')}>
        <Panel />
      </aside>
    )
  }
  return (
    <RadixDialog.Root open={drawer} onOpenChange={setDrawer}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/35" />
        <RadixDialog.Content aria-describedby={undefined} data-testid="context-panel"
          className={cn('drawer fixed inset-y-0 left-18 z-50 flex w-70 flex-col border-r border-border bg-surface shadow-float focus:outline-none',
            !compact && 'xl:left-52')}>
          <RadixDialog.Title className="sr-only">{t('Side panel')}</RadixDialog.Title>
          <Panel />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
