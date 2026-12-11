import { useEffect, useMemo } from 'react'
import { Navigate, Outlet, useLocation, useMatches } from 'react-router'
import { DialogHost } from '@/components/ui/DialogHost'
import { ScopeChipContext } from '@/components/ui/pageChips'
import { ToastHost } from '@/components/ui/ToastHost'
import { ReauthDialog } from '@/features/auth/ReauthDialog'
import { MoveChatsDialog } from '@/features/chat/components/MoveChatsDialog'
import { DictationHost } from '@/features/dictation/DictationHost'
import { useAttentionAlerts } from '@/features/attention/useAttentionAlerts'
import { useAppEvents } from '@/features/chat/useAppEvents'
import { CodeQueueRunner } from '@/features/code/CodeQueueRunner'
import { AppBackground } from '@/features/appearance/AppBackground'
import { useServiceWorkerLinks } from '@/features/notifications/useServiceWorkerLinks'
import { Island } from '@/features/island/Island'
import { PluginOverlays } from '@/features/plugins/overlays'
import { PluginFences } from '@/features/plugins/slots'
import { CaptureSheet } from '@/features/capture/CaptureSheet'
import { useOfflineSync } from '@/features/capture/offlineSync'
import { openCapture } from '@/features/capture/captureStore'
import { CommandPalette } from '@/features/search/CommandPalette'
import { isOffAddress, useOffPages } from '@/features/settings/navigation'
import { useAppearanceSync } from '@/features/settings/useAppearanceSync'
import { useLanguageSync } from '@/features/settings/useLanguageSync'
import { ShareDialog } from '@/features/shares/ShareDialog'
import { ShortcutSheet } from '@/features/shortcuts/ShortcutSheet'
import { useHasKeyboard, useShortcutSheet } from '@/features/shortcuts/sheetStore'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { useHistoryTrail } from '@/hooks/historyTrail'
import { useShortcut } from '@/hooks/useShortcut'
import { ContextPanel } from './ContextPanel'
import { OfflineStatus } from './OfflineStatus'
import { TopBar } from './mobileNav'
import { placeTarget, useLastPlaces, useRememberPlace } from './lastPlaces'
import { MobileTabBar } from './MobileTabBar'
import { PersistentLayer } from './PersistentLayer'
import type { RouteHandle } from './mobileNavStore'
import { useNavigationKeys } from './navigationKeys'
import { hasPanel, panelBesidePage, placeAt } from './placePanels'
import { Rail } from './Rail'
import { ScopeControl } from './ScopeControl'
import { useSidebar, useZenMode } from './sidebarStore'
import { useBackToClose } from './useBackToClose'
import { usePageScroll } from './usePageScroll'
import { useSheetSwipe } from './useSheetSwipe'

/** The pages that show only what the switcher allows. */
// The pages with the project chip; it is one choice for all of them (spec 30 §1).
const SCOPED = ['/', '/home', '/chats', '/tasks', '/calendar', '/documents', '/files', '/profile', '/code', '/notifications']

export function AppLayout() {
  const main = usePageScroll()
  useAppearanceSync()
  useLanguageSync()
  useAppEvents()
  useAttentionAlerts()
  useOfflineSync()
  useServiceWorkerLinks()
  // Where each history entry is, for the back buttons of list → detail (hooks/historyTrail.ts).
  useHistoryTrail()
  // Phones: a bottom sheet follows a pull down and goes away; back closes what is open.
  useSheetSwipe()
  useBackToClose()
  // Where you were in each section, for the rail, the tabs and the launcher (spec 30).
  useRememberPlace()
  const location = useLocation()
  // A page that is turned off (Settings > Pages) is not part of the app: its address leads Home.
  const off = isOffAddress(location.pathname, useOffPages())
  // Phone: top bar and tabs; tablet and desktop: the rail, the place's panel and the page.
  const { device, wide } = useDeviceClass()
  const phone = device === 'phone'
  const zen = useZenMode((s) => s.active)
  // Ctrl+\ hides or shows the place's panel: beside the page from 1024px up, a drawer below.
  useShortcut('app.sidebar', () => {
    const { collapsed, setCollapsed, drawer, setDrawer } = useSidebar.getState()
    if (panelBesidePage(wide, location.pathname)) setCollapsed(!collapsed)
    else if (!phone && hasPanel(placeAt(window.location.pathname))) setDrawer(!drawer)
  })
  // G then a letter, Ctrl+1…9.
  useNavigationKeys()
  // ? shows every shortcut (not on touch-only devices, which have no keyboard to use).
  const keyboard = useHasKeyboard()
  useShortcut('app.shortcuts', () => useShortcutSheet.getState().setOpen(true), keyboard)
  // Not gated on a keyboard being seen: a key listener costs nothing without one.
  useShortcut('app.capture', () => openCapture())
  // Close a tablet's panel drawer whenever the page changes, and leave Zen Write Mode off documents.
  useEffect(() => {
    useSidebar.getState().setDrawer(false)
    if (!location.pathname.startsWith('/documents/')) {
      useZenMode.getState().setActive(false)
    }
  }, [location.pathname, location.search])
  // A conversation has a header of its own (with a back button on a phone) and no tab bar.
  const handles = useMatches().map((m) => m.handle as RouteHandle | undefined)
  const ownHeader = handles.some((h) => h?.ownMobileHeader)
  const ownPhoneHeader = handles.some((h) => h?.ownPhoneHeader)
  const scoped = SCOPED.some((p) => (p === '/' ? location.pathname === '/' : location.pathname === p || location.pathname.startsWith(`${p}/`)))
  const place = placeAt(location.pathname) ?? (location.pathname.startsWith('/settings') ? 'settings' : undefined)
  const scopeChip = useMemo(() => (scoped ? <ScopeControl /> : null), [scoped])

  return (
    <div className="flex h-full">
      {/* Settings > Appearance > Background: behind everything else. */}
      <AppBackground />
      {/* Tablet and desktop: the rail, then the place's panel (the Chats list). */}
      {!phone && !zen && <Rail />}
      {!phone && !zen && <ContextPanel />}
      {/* The page column. The Dynamic Island floats at the top centre of it (not of the
          window), over the page header; see features/island/Island.tsx. */}
      <div id="main-column" data-place={place} className="relative flex min-w-0 flex-1 flex-col">
        {!ownHeader && !zen && <TopBar phoneHidden={ownPhoneHeader} place={place} />}
        {!zen && <Island />}
        {/* relative: anything absolutely placed inside a page is held (and clipped) here,
            so it can never make the whole window scroll. */}
        <main className="page relative min-h-0 flex-1 overflow-y-auto" ref={main}>
          {/* The project chip (All projects, Uncategorized, a project) leads the page's row of
              chips (<PageChips>) on the pages that filter by project. */}
          <ScopeChipContext.Provider value={scopeChip}>
            {off ? <Navigate to="/home" replace /> : <Outlet />}
          </ScopeChipContext.Provider>
        </main>
        {/* Phones: the tabs along the bottom (a conversation keeps that edge for its message box). */}
        {phone && !ownHeader && !zen && <MobileTabBar />}
      </div>
      <PersistentLayer />
      {/* Plugins' overlays: over the pages, under every dialog; outside the routes, so they stay. */}
      <PluginOverlays />
      <ReauthDialog />
      <DialogHost />
      <MoveChatsDialog />
      <ShareDialog />
      <ToastHost />
      <OfflineStatus />
      <CodeQueueRunner />
      <CommandPalette placeOf={(to) => placeTarget(to, window.location.pathname, useLastPlaces.getState().places)} />
      <CaptureSheet />
      {/* Plugins' chat.block fences, registered for chat answers to draw. */}
      <PluginFences />
      <ShortcutSheet />
      <DictationHost />
    </div>
  )
}
