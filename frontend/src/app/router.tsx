import type { ComponentType } from 'react'
import { createBrowserRouter, redirect, type RouteObject, type To } from 'react-router'
import { LoginPage } from '@/features/auth/LoginPage'
import { RequireAuth } from '@/features/auth/RequireAuth'
import { ConversationPage } from '@/features/chat/pages/ConversationPage'
import { SettingsIndex, SettingsLayout } from '@/features/settings/pages/SettingsLayout'
import { AppLayout } from './AppLayout'
import type { RouteHandle } from './mobileNavStore'
import { navMotion, STACKED } from './pageTransition'
import { prepareChat } from '@/features/chat/api'
import { timelineQuery } from '@/features/agents/api'
import { runQuery } from '@/features/runs/api'
import { queryClient } from '@/lib/queryClient'
import { scopeChatFilters } from './projectStore'
import { trackTransition } from '@/lib/viewTransitions'
import { RouteError } from './RouteError'
import { StartPage } from './StartPage'
import { setPageWarmer } from './warmPages'
import { dockSides, hasDock } from './pagePictures'
import { holdPushForFirstDraw } from './slideClock'

/**
 * Loads a page's code only when it is first opened. Chat is in the main bundle;
 * everything else (the calendar, the document editor, settings, …) arrives when
 * you go there, which keeps the first load small, especially on a phone.
 *
 *   { path: 'files', ...page(() => import('@/features/files/FilesPage'), 'FilesPage') }
 */
function page<Module, Name extends keyof Module>(load: () => Promise<Module>, name: Name) {
  return { lazy: async () => ({ Component: (await load())[name] as ComponentType }) }
}

const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  // A share link: a read-only copy for anyone who has the address. No login.
  { path: '/s/:token', errorElement: <RouteError />, ...page(() => import('@/features/shares/SharedPage'), 'SharedPage') },
  {
    // Everything below requires a logged-in session.
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      // The agent's browser on its own (a separate window, or a phone): no sidebar.
      { path: 'browser/:conversationId', ...page(() => import('@/features/browser/BrowserPage'), 'BrowserPage') },
      {
        element: <AppLayout />,
        children: [
          { index: true, element: <StartPage /> },
          { path: 'home', ...page(() => import('@/features/home/HomePage'), 'HomePage') },
          // The share target and the app icon's shortcuts (spec 34): opens the capture sheet.
          { path: 'capture', ...page(() => import('@/features/capture/CapturePage'), 'CapturePage') },
          { path: 'setup', ...page(() => import('@/features/setup/SetupPage'), 'SetupPage') },
          {
            path: 'c/:conversationId',
            // Its conversation, messages and the Chats panel's list are in the cache before the
            // page changes (300 ms at most): the transition's new picture is the finished chat,
            // with nothing arriving in pieces after it (spec 30 §3, running-chat performance).
            loader: async ({ params }) => {
              await prepareChat(queryClient, params.conversationId!, scopeChatFilters(), (conversation) =>
                conversation.active_run_id
                  ? Promise.all([queryClient.ensureQueryData(timelineQuery(conversation.active_run_id)), queryClient.ensureQueryData(runQuery(conversation.active_run_id))])
                  : Promise.resolve())
              return null
            },
            element: <ConversationPage />,
            handle: { ownMobileHeader: true } satisfies RouteHandle,
          },
          { path: 'chats', ...page(() => import('@/features/chat/pages/ChatsPage'), 'ChatsPage') },
          { path: 'projects', ...page(() => import('@/features/projects/ProjectsPage'), 'ProjectsPage') },
          { path: 'search', ...page(() => import('@/features/search/SearchPage'), 'SearchPage') },
          { path: 'files', ...page(() => import('@/features/files/FilesPage'), 'FilesPage') },
          { path: 'documents', ...page(() => import('@/features/documents/DocumentsPage'), 'DocumentsPage') },
          // On a phone an open document has its own header (back, title, actions).
          { path: 'documents/:documentId', ...page(() => import('@/features/documents/DocumentsPage'), 'DocumentsPage'), handle: { ownPhoneHeader: true } satisfies RouteHandle },
          // A document addressed by its file: /documents/<folder>/<name>.md
          { path: 'documents/*', ...page(() => import('@/features/documents/DocumentsPage'), 'DocumentsPage'), handle: { ownPhoneHeader: true } satisfies RouteHandle },
          { path: 'views/:viewId', ...page(() => import('@/features/views/ViewPage'), 'ViewPage') },
          { path: 'tasks', ...page(() => import('@/features/tasks/TasksPage'), 'TasksPage') },
          { path: 'calendar', ...page(() => import('@/features/calendar/CalendarPage'), 'CalendarPage') },
          { path: 'focus', ...page(() => import('@/features/focus/FocusPage'), 'FocusPage') },
          { path: 'music', ...page(() => import('@/features/music/MusicPage'), 'MusicPage') },
          { path: 'profile', ...page(() => import('@/features/profile/ProfilePage'), 'ProfilePage') },
          // Stats and Settings → Profile are one page now (spec 33 §5.3b); old links land there.
          { path: 'stats', loader: ({ request }) => redirect(new URL(request.url).searchParams.get('view') === 'days' ? '/profile#day-plans' : '/profile') },
          { path: 'runs', ...page(() => import('@/features/runs/pages/RunsPage'), 'RunsPage') },
          { path: 'runs/:runId', ...page(() => import('@/features/runs/pages/RunDetailPage'), 'RunDetailPage') },
          { path: 'code', ...page(() => import('@/features/code/CodePage'), 'CodePage') },
          // The Git view without a job (a static segment: ranked above code/:jobId).
          { path: 'code/git', ...page(() => import('@/features/code/CodePage'), 'CodePage') },
          // One job: on a phone its own bar (back, state, title) is the header.
          { path: 'code/:jobId', ...page(() => import('@/features/code/CodePage'), 'CodePage'), handle: { ownPhoneHeader: true } satisfies RouteHandle },
          { path: 'automations', ...page(() => import('@/features/automations/AutomationsPage'), 'AutomationsPage') },
          { path: 'agents', ...page(() => import('@/features/profiles/pages/ProfilesPage'), 'ProfilesPage') },
          { path: 'memory', ...page(() => import('@/features/memory/MemoryPage'), 'MemoryPage') },
          { path: 'notifications', ...page(() => import('@/features/notifications/NotificationsPage'), 'NotificationsPage') },
          { path: 'activity', ...page(() => import('@/features/activity/ActivityPage'), 'ActivityPage') },
          // A plugin's own page (its `page` UI), listed under Plugins in the sidebar and Ctrl+K.
          { path: 'plugins/:pluginId/:uiId', ...page(() => import('@/features/plugins/PluginPage'), 'PluginPage') },
          {
            path: 'settings',
            element: <SettingsLayout />,
            children: [
              { index: true, element: <SettingsIndex /> },
              { path: 'general', ...page(() => import('@/features/settings/pages/GeneralPage'), 'GeneralPage') },
              { path: 'profile', loader: () => redirect('/profile') },
              { path: 'appearance', ...page(() => import('@/features/settings/pages/AppearancePage'), 'AppearancePage') },
              { path: 'pages', ...page(() => import('@/features/settings/pages/PagesPage'), 'PagesPage') },
              { path: 'focus', ...page(() => import('@/features/focus/FocusSettingsPage'), 'FocusSettingsPage') },
              { path: 'island', ...page(() => import('@/features/island/IslandSettingsPage'), 'IslandSettingsPage') },
              { path: 'dayplan', ...page(() => import('@/features/dayplan/DayPlanSettingsPage'), 'DayPlanSettingsPage') },
              { path: 'skills', ...page(() => import('@/features/skills/SkillsSettingsPage'), 'SkillsSettingsPage') },
              { path: 'dictation', ...page(() => import('@/features/dictation/DictationSettingsPage'), 'DictationSettingsPage') },
              { path: 'devices', ...page(() => import('@/features/devices/DevicesSettingsPage'), 'DevicesSettingsPage') },
              { path: 'voice', ...page(() => import('@/features/voice/VoiceSettingsPage'), 'VoiceSettingsPage') },
              { path: 'providers', ...page(() => import('@/features/providers/ProvidersPage'), 'ProvidersPage') },
              { path: 'permissions', ...page(() => import('@/features/agents/PermissionsPage'), 'PermissionsPage') },
              { path: 'workspace', ...page(() => import('@/features/files/WorkspaceSettingsPage'), 'WorkspaceSettingsPage') },
              { path: 'web', ...page(() => import('@/features/web/WebSettingsPage'), 'WebSettingsPage') },
              { path: 'mcp', ...page(() => import('@/features/mcp/McpSettingsPage'), 'McpSettingsPage') },
              { path: 'plugins', ...page(() => import('@/features/plugins/PluginsSettingsPage'), 'PluginsSettingsPage') },
              { path: 'plugins/:pluginId', ...page(() => import('@/features/plugins/PluginDetailPage'), 'PluginDetailPage') },
              { path: 'notifications', ...page(() => import('@/features/notifications/NotificationSettingsPage'), 'NotificationSettingsPage') },
              { path: 'memory', ...page(() => import('@/features/memory/MemorySettingsPage'), 'MemorySettingsPage') },
              { path: 'properties', ...page(() => import('@/features/properties/PropertiesSettingsPage'), 'PropertiesSettingsPage') },
              { path: 'sharing', ...page(() => import('@/features/shares/SharedLinksPage'), 'SharedLinksPage') },
              { path: 'usage', ...page(() => import('@/features/usage/UsagePage'), 'UsagePage') },
              { path: 'advanced', ...page(() => import('@/features/settings/pages/AdvancedPage'), 'AdvancedPage') },
            ],
          },
        ],
      },
    ],
  },
]

export const router = createBrowserRouter(routes)

/*
 * Warming a page's code before it is opened (warmPages.ts): the lazy loader of each address,
 * from the routes as written (before React Router turns them into its own).
 */
const lazyByPath = new Map<string, () => Promise<unknown>>()
;(function collect(list: RouteObject[], prefix: string) {
  for (const route of list) {
    const path = route.path === undefined ? prefix : route.path.startsWith('/') ? route.path : `${prefix.replace(/\/$/, '')}/${route.path}`
    if (typeof route.lazy === 'function' && route.path !== undefined) lazyByPath.set(path, route.lazy as () => Promise<unknown>)
    if (route.children) collect(route.children, path)
  }
})(routes, '/')
const warmed = new Set<string>()
setPageWarmer((path) => {
  const load = lazyByPath.get(path)
  if (!load || warmed.has(path)) return
  warmed.add(path)
  void load().catch(() => warmed.delete(path))
})


/*
 * Every page change goes through one transition (spec 30 §3, styles/app.css `.page`): only
 * the page area moves, the rail, header and tab bar stay. React Router starts it per
 * navigation (`viewTransition: true`), so it is switched on here for all of them;
 * navMotion() says how the page moves (a cross-fade to another page, a push or pop between
 * a list and its item on a stacked screen) and nothing when it stays on the page (a tab, a
 * filter, another item beside the list). Also nothing while a dialog, menu or drawer is
 * open: it has its own closing animation, and the page area would be drawn over it.
 * With reduced motion the transition is still there, as a plain fade (app.css).
 */
const isStacked = () => window.matchMedia?.(STACKED)?.matches ?? false

/** The pathname `to` goes to, or null when it stays where it is (`?tab=…`, `#…`, relative). */
function targetPath(to: To | null): string | null {
  const path = to === null ? undefined : typeof to === 'string' ? to : to.pathname
  return path?.startsWith('/') ? path : null
}

const navigate = router.navigate.bind(router)
router.navigate = ((to: To | number | null, options?: Parameters<typeof navigate>[1]) => {
  if (typeof to === 'number') return navigate(to)
  const target = targetPath(to)
  const motion = target === null ? 'none' : navMotion(window.location.pathname, target, isStacked())
  const still = motion === 'none' || document.querySelector('[role="dialog"]') !== null
  // Links pass `viewTransition: undefined`, so it has to be filled in after their options.
  // flushSync with it: the transition starts in this task and the new page is drawn in one go
  // inside it. React Router's default waits for two passes of effects before starting it and
  // then draws the page in 5 ms slices, while the screen is frozen (55-60 ms more at 1x).
  return navigate(to, still ? options : { ...options, viewTransition: options?.viewTransition ?? true, flushSync: options?.flushSync ?? true })
}) as typeof router.navigate

/*
 * Which way the page moves, for the CSS: `html[data-nav="push|pop|fade|none"]`. Set on every
 * change of address, so going back with the browser (a POP, which React Router animates when
 * the way there was animated) slides the right way too.
 */
let shown = window.location.pathname
router.subscribe((state) => {
  const path = state.location.pathname
  if (path === shown) return
  document.documentElement.dataset.nav = navMotion(shown, path, isStacked())
  shown = path
})

/*
 * A navigation's view transition (app.css):
 *  - html[data-vt-nav] is 'old' while the pictures of the page you leave are taken (from the
 *    call to the start of the update), then 'new'. The page is named only in a phone's push or
 *    pop; any other change cross-fades the whole window (app.css). html[data-vt-dock] says
 *    whether the phone's tab bar leaves or comes back (pagePictures.ts). The page, top bar and tab bar have their
 *    view-transition-names only while it is set: a name makes its element a backdrop root, and
 *    frosted glass inside the page would blur nothing the rest of the time. The page and top
 *    bar you leave get names of their own, so each picture stays in its own box: under one
 *    name the browser drew the old page in the new page's box, and it jumped sideways when the
 *    Chats panel came or went, and up or down with the top bar.
 *  - html[data-sliding] marks a push or pop (a phone or an upright tablet): a chat's header then
 *    takes the top bar's place, so the bar area cross-fades while the page slides.
 * Both are cleared once the transition has finished. The calendar's transitions are not
 * navigations (they clear data-nav): the page has no name in them and changes at once.
 */
const startViewTransition = document.startViewTransition?.bind(document)
if (startViewTransition) {
  document.startViewTransition = ((update?: ViewTransitionUpdateCallback) => {
    const root = document.documentElement
    const nav = root.dataset.nav
    const navigation = (nav === 'fade' || nav === 'push' || nav === 'pop') && typeof update === 'function'
    const sliding = nav === 'push' || nav === 'pop'
    if (sliding) root.dataset.sliding = nav
    if (navigation) root.dataset.vtNav = 'old'
    // Whether the page you leave has the phone's tab bar (pagePictures.ts).
    const dockBefore = navigation ? hasDock() : false
    const transition = startViewTransition(
      navigation
        ? () => {
            // The old pictures are taken: the new page has the usual names.
            root.dataset.vtNav = 'new'
            return Promise.resolve(update()).then(() => {
              const dock = dockSides(dockBefore, hasDock())
              if (dock) root.dataset.vtDock = dock
            })
          }
        : update,
    )
    // Heavy work (a long chat's history) waits for it to end (lib/viewTransitions.ts).
    trackTransition(transition)
    // A push waits, one frame in, for the item's first draw, so it slides over all its frames
    // (slideClock.ts).
    if (navigation && nav === 'push') void transition.ready.then(holdPushForFirstDraw, () => {})
    void transition.finished.finally(() => {
      if (navigation) delete root.dataset.vtNav
      if (root.dataset.sliding === nav) delete root.dataset.sliding
      if (navigation) delete root.dataset.vtDock
    })
    return transition
  }) as typeof document.startViewTransition
}
