import { useMemo } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useProjects, type Project } from '@/features/tasks/api'

/** What is shown while no project is chosen: only what is in no project, or everything. */
export type ScopeView = 'uncategorized' | 'all'

/** The choice: a project, or (while `projectId` is null) one of the two views. */
export interface ScopeChoice {
  projectId: string | null
  view: ScopeView
}

/** All projects until something else is chosen (spec 28 §2). */
export const DEFAULT_SCOPE: ScopeChoice = { projectId: null, view: 'all' }

/** The key it is kept under in this browser (never renamed: older choices load from it). */
export const SCOPE_STORAGE_KEY = 'anemo-project'

/**
 * What the app shows, chosen with the project chip on any page (and the Chats panel's
 * project chips): one setting for every page (spec 30 §1), so picking a project on Tasks
 * shows it on Chats, Docs, Calendar, Code, the Inbox, Home and Files too:
 *  - All projects (the default): everything together,
 *  - Uncategorized: only what is in no project,
 *  - a project: only that project's things, and new ones (a new chat too) are created in it.
 * Remembered on this device (localStorage) and kept in step across its tabs.
 *
 * The `page` arguments are kept for the callers written for per-page scopes (spec 28) and
 * are ignored now.
 */
interface ProjectState {
  scope: ScopeChoice
  /** Counts every choice made with the chip, the same one again included (not kept): a page
   *  that acts on a choice (Files goes to the project's folder) follows it. */
  picks: number
  /** Set by a page whose content can wander off the chosen project (Files, browsed out of the
   *  project's folder): the chip is dimmed and a tap on it calls this to go back. Not kept. */
  chipBack: (() => void) | null
  setChipBack: (back: (() => void) | null) => void
  /** Choose a project. `null` leaves it, back to the view chosen last. */
  setProjectId: (id: string | null, page?: string) => void
  /** Show Uncategorized or All, and leave the project. */
  setView: (view: ScopeView, page?: string) => void
}

export const useProjectStore = create<ProjectState>()(
  persist(
    (set) => ({
      scope: DEFAULT_SCOPE,
      picks: 0,
      chipBack: null,
      setChipBack: (chipBack) => set({ chipBack }),
      setProjectId: (projectId) => set((s) => ({ scope: { ...s.scope, projectId }, picks: s.picks + 1 })),
      setView: (view) => set((s) => ({ scope: { projectId: null, view }, picks: s.picks + 1 })),
    }),
    {
      name: SCOPE_STORAGE_KEY,
      // Version 2: one choice for every page. The per-page choices of version 1 (spec 28)
      // are not carried over: the app starts at All projects again.
      version: 2,
      migrate: () => ({ scope: DEFAULT_SCOPE }),
      partialize: (s) => ({ scope: s.scope }),
    },
  ),
)

// Another tab of this browser changed it: follow.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SCOPE_STORAGE_KEY) void useProjectStore.persist.rehydrate()
  })
}

/** The Chats panel's list filters for the choice now (read outside React, by the chat route's loader). */
export function scopeChatFilters(): { projectId?: string; noProject?: boolean } {
  const { projectId, view } = useProjectStore.getState().scope
  if (projectId) return { projectId }
  return view === 'uncategorized' ? { noProject: true } : {}
}

/** The choice (the same on every page; `page` is ignored). */
export function useScopeChoice(_page?: string): ScopeChoice {
  return useProjectStore((s) => s.scope)
}

/** The chosen project, or null in Uncategorized and All (also when it was deleted or archived). */
export function useCurrentProject(page?: string): Project | null {
  const { projectId } = useScopeChoice(page)
  const projects = useProjects()
  if (!projectId) return null
  return projects.data?.find((p) => p.id === projectId && !p.archived) ?? null
}

export type Scope = { kind: 'project'; project: Project } | { kind: ScopeView }

/** What a page shows (the current page by default): a project, Uncategorized or All. */
export function useScope(page?: string): Scope {
  const project = useCurrentProject(page)
  const { view } = useScopeChoice(page)
  return useMemo<Scope>(() => (project ? { kind: 'project', project } : { kind: view }), [project, view])
}

/** Whether something of this project (or of none) belongs to what the switcher shows. */
export function inScope(scope: Scope, projectId: string | null | undefined): boolean {
  if (scope.kind === 'project') return projectId === scope.project.id
  return scope.kind === 'all' || !projectId
}
