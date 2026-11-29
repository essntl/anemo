import { useEffect } from 'react'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Navigate, Outlet, useLocation, useMatches } from 'react-router'
import { DialogHost } from '@/components/ui/DialogHost'
import { ToastHost } from '@/components/ui/ToastHost'
import { ReauthDialog } from '@/features/auth/ReauthDialog'
import { MoveChatsDialog } from '@/features/chat/components/MoveChatsDialog'
import { DictationHost } from '@/features/dictation/DictationHost'
import { useAppEvents } from '@/features/chat/useAppEvents'
import { CodeQueueRunner } from '@/features/code/CodeQueueRunner'
import { AppBackground } from '@/features/appearance/AppBackground'
import { useServiceWorkerLinks } from '@/features/notifications/useServiceWorkerLinks'
import { Island } from '@/features/island/Island'
import { PluginOverlays } from '@/features/plugins/overlays'
import { PluginFences } from '@/features/plugins/slots'
import { CommandPalette } from '@/features/search/CommandPalette'
import { isOffAddress, useOffPages } from '@/features/settings/navigation'
import { useAppearanceSync } from '@/features/settings/useAppearanceSync'
import { useLanguageSync } from '@/features/settings/useLanguageSync'
import { ShareDialog } from '@/features/shares/ShareDialog'
import { ShortcutSheet } from '@/features/shortcuts/ShortcutSheet'
import { useHasKeyboard, useShortcutSheet } from '@/features/shortcuts/sheetStore'
import { useDeviceClass } from '@/hooks/useDeviceClass'
import { useShortcut } from '@/hooks/useShortcut'
import { ContextPanel } from './ContextPanel'
import { TopBar } from './mobileNav'
import { MobileTabBar } from './MobileTabBar'
import { PersistentLayer } from './PersistentLayer'
import { type RouteHandle, useMobileNav } from './mobileNavStore'
import { useNavigationKeys } from './navigationKeys'
import { hasPanel, placeAt } from './placePanels'
import { Rail } from './Rail'
import { Sidebar } from './Sidebar'
import { useSidebar } from './sidebarStore'
import { useBackToClose } from './useBackToClose'
import { useSheetSwipe } from './useSheetSwipe'
import { useSidebarSwipe } from './useSidebarSwipe'
import { t } from '@/lib/i18n'

/** On phones the menu with the chat list slides in from the left (menu button, or swipe
 *  right); the scrim, Esc, navigating or a swipe left closes it. See useSidebarSwipe.
 *  Phones only: tablets and desktops have the rail and the Chats panel instead. */
function SidebarDrawer() {
  const { open, setOpen } = useMobileNav()
  const foldPagesFirst = (e: Event) => {
    const { pagesOpen, setPagesOpen } = useMobileNav.getState()
    if (!pagesOpen) return
    e.preventDefault()
    setPagesOpen(false)
  }
  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fade fixed inset-0 z-40 bg-black/40 md:hidden" />
        <RadixDialog.Content
          aria-describedby={undefined}
          // While the pages card is open, Esc and a tap outside fold the card, not the menu
          // (right after the card opens, Radix may still hand them to the menu).
          onEscapeKeyDown={foldPagesFirst}
          onPointerDownOutside={foldPagesFirst}
          className="drawer fixed inset-y-0 left-0 z-50 flex w-[min(85vw,20rem)] shadow-float focus:outline-none md:hidden"
        >
          <RadixDialog.Title className="sr-only">{t('Menu')}</RadixDialog.Title>
          <Sidebar className="w-full pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]" onClose={() => setOpen(false)} />
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** The pages that show only what the switcher allows. */
const SCOPED = ['/', '/home', '/tasks', '/calendar', '/documents', '/files', '/stats']

export function AppLayout() {
  useAppearanceSync()
  useLanguageSync()
  useAppEvents()
  useServiceWorkerLinks()
  useSidebarSwipe()
  // Phones: a bottom sheet follows a pull down and goes away; back closes what is open.
  useSheetSwipe()
  useBackToClose()
  const location = useLocation()
  // A page that is turned off (Settings > Pages) is not part of the app: its address leads Home.
  const off = isOffAddress(location.pathname, useOffPages())
  // Phone: top bar and tabs; tablet and desktop: the rail, the place's panel and the page.
  const { device, wide } = useDeviceClass()
  const phone = device === 'phone'
  // Ctrl+\ hides or shows the place's panel: beside the page from 1024px up, a drawer below.
  useShortcut('app.sidebar', () => {
    const { collapsed, setCollapsed, drawer, setDrawer } = useSidebar.getState()
    if (wide) setCollapsed(!collapsed)
    else if (!phone && hasPanel(placeAt(window.location.pathname))) setDrawer(!drawer)
  })
  // G then a letter, Ctrl+1…9.
  useNavigationKeys()
  // ? shows every shortcut (not on touch-only devices, which have no keyboard to use).
  const keyboard = useHasKeyboard()
  useShortcut('app.shortcuts', () => useShortcutSheet.getState().setOpen(true), keyboard)
  const setOpen = useMobileNav((s) => s.setOpen)
  // Close the phone menu (and a tablet's panel drawer) whenever the page changes (e.g. after tapping a link in it).
  useEffect(() => {
    setOpen(false)
    useSidebar.getState().setDrawer(false)
  }, [location.pathname, location.search, setOpen])
  // Pages like a conversation put the menu button into their own header instead.
  const handles = useMatches().map((m) => m.handle as RouteHandle | undefined)
  const ownHeader = handles.some((h) => h?.ownMobileHeader)
  const ownPhoneHeader = handles.some((h) => h?.ownPhoneHeader)
  const scoped = SCOPED.some((p) => (p === '/' ? location.pathname === '/' : location.pathname === p || location.pathname.startsWith(`${p}/`)))

  return (
    <div className="flex h-full">
      {/* Settings > Appearance > Background: behind everything else. */}
      <AppBackground />
      {/* Tablet and desktop: the rail, then the place's panel (the Chats list). */}
      {!phone && <Rail />}
      {!phone && <ContextPanel />}
      {phone && <SidebarDrawer />}
      {/* The page column. The Dynamic Island floats at the top centre of it (not of the
          window), over the page header; see features/island/Island.tsx. */}
      <div id="main-column" className="relative flex min-w-0 flex-1 flex-col">
        {/* The project chip (All projects, Uncategorized, a project) by the title, on the pages it filters. */}
        {!ownHeader && <TopBar scoped={scoped} phoneHidden={ownPhoneHeader} />}
        <Island />
        {/* relative: anything absolutely placed inside a page is held (and clipped) here,
            so it can never make the whole window scroll. */}
        <main className="page relative min-h-0 flex-1 overflow-y-auto">
          {off ? <Navigate to="/home" replace /> : <Outlet />}
        </main>
        {/* Phones: the tabs along the bottom (a conversation keeps that edge for its message box). */}
        {phone && !ownHeader && <MobileTabBar />}
      </div>
      <PersistentLayer />
      {/* Plugins' overlays: over the pages, under every dialog; outside the routes, so they stay. */}
      <PluginOverlays />
      <ReauthDialog />
      <DialogHost />
      <MoveChatsDialog />
      <ShareDialog />
      <ToastHost />
      <CodeQueueRunner />
      <CommandPalette />
      {/* Plugins' chat.block fences, registered for chat answers to draw. */}
      <PluginFences />
      <ShortcutSheet />
      <DictationHost />
    </div>
  )
}
