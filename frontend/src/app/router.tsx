import type { ComponentType } from 'react'
import { createBrowserRouter, type To } from 'react-router'
import { LoginPage } from '@/features/auth/LoginPage'
import { RequireAuth } from '@/features/auth/RequireAuth'
import { ConversationPage } from '@/features/chat/pages/ConversationPage'
import { SettingsIndex, SettingsLayout } from '@/features/settings/pages/SettingsLayout'
import { AppLayout } from './AppLayout'
import { useProjectStore } from './projectStore'
import type { RouteHandle } from './mobileNavStore'
import { staysOnPage } from './pageTransition'
import { RouteError } from './RouteError'
import { StartPage } from './StartPage'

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

export const router = createBrowserRouter([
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
          { path: 'setup', ...page(() => import('@/features/setup/SetupPage'), 'SetupPage') },
          {
            path: 'c/:conversationId',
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
          { path: 'stats', ...page(() => import('@/features/stats/StatsPage'), 'StatsPage') },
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
              { path: 'profile', ...page(() => import('@/features/profile/ProfilePage'), 'ProfilePage') },
              { path: 'appearance', ...page(() => import('@/features/settings/pages/AppearancePage'), 'AppearancePage') },
              { path: 'pages', ...page(() => import('@/features/settings/pages/PagesPage'), 'PagesPage') },
              { path: 'focus', ...page(() => import('@/features/focus/FocusSettingsPage'), 'FocusSettingsPage') },
              { path: 'island', ...page(() => import('@/features/island/IslandSettingsPage'), 'IslandSettingsPage') },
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
])

// The project chip of each page reads the page shown from here (projectStore), set before
// the new page renders, so it never draws once with the last page's choice.
useProjectStore.getState().setPage(router.state.location.pathname)
router.subscribe((state) => useProjectStore.getState().setPage(state.location.pathname))

/*
 * Page changes cross-fade (the .page rules in styles/app.css). React Router does this
 * per navigation (`viewTransition: true`), so it is switched on here for all of them,
 * except where it would get in the way:
 *  - it stays on the same page (staysOnPage: a tab, a filter, another item of the page);
 *  - a dialog, menu or the phone drawer is open: it has its own closing animation, and
 *    the page area would be drawn on top of it during a transition;
 *  - the user asked the system for less motion.
 */
const navigate = router.navigate.bind(router)
router.navigate = ((to: To | number | null, options?: Parameters<typeof navigate>[1]) => {
  if (typeof to === 'number') return navigate(to)
  const still =
    staysOnPage(to, window.location.pathname) ||
    document.querySelector('[role="dialog"]') !== null ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  // Links pass `viewTransition: undefined`, so it has to be filled in after their options.
  return navigate(to, still ? options : { ...options, viewTransition: options?.viewTransition ?? true })
}) as typeof router.navigate
