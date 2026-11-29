import { useMemo } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { pageAt } from '@/features/settings/navigation'
import { useProjects, type Project } from '@/features/tasks/api'

/** What is shown while no project is chosen: only what is in no project, or everything. */
export type ScopeView = 'uncategorized' | 'all'

/** One page's choice: a project, or (while `projectId` is null) one of the two views. */
export interface ScopeChoice {
  projectId: string | null
  view: ScopeView
}

/** Every page starts at All projects (spec 28 §2). */
export const DEFAULT_SCOPE: ScopeChoice = { projectId: null, view: 'all' }

/**
 * The key a page's choice is kept under: its page id (`chats` for a new chat at `/` and a
 * conversation at `/c/…`, `focus` for /stats), or the first part of the address for
 * pages that are not in the menus (/views/…).
 */
export function scopeKey(pathname: string): string {
  if (pathname === '/' || pathname === '') return 'chats'
  return pageAt(pathname) ?? pathname.split('/')[1] ?? ''
}

/**
 * What each page shows, chosen with the chip next to its title (and, for Chats, the
 * project chips of the Chats panel):
 *  - All projects (the default): everything together,
 *  - Uncategorized: only what is in no project,
 *  - a project: only that project's things, and new ones are created in it.
 * Kept per page (`scopes`), so filtering Tasks to a project leaves Documents alone.
 * Remembered on this device.
 *
 * `page` is the address the app shows (kept in step by router.tsx), so `useScope()` reads
 * the current page's choice without a router.
 */
interface ProjectState {
  page: string
  scopes: Record<string, ScopeChoice>
  setPage: (pathname: string) => void
  /** Choose a project on a page (the current one by default). `null` leaves it, back to the view chosen last. */
  setProjectId: (id: string | null, page?: string) => void
  /** Show Uncategorized or All on a page (the current one by default), and leave the project. */
  setView: (view: ScopeView, page?: string) => void
}

const initialPage = typeof window === 'undefined' ? '/' : window.location.pathname

export const useProjectStore = create<ProjectState>()(
  persist(
    (set) => ({
      page: initialPage,
      scopes: {},
      setPage: (page) => set({ page }),
      setProjectId: (projectId, page) =>
        set((s) => {
          const key = page ?? scopeKey(s.page)
          return { scopes: { ...s.scopes, [key]: { ...(s.scopes[key] ?? DEFAULT_SCOPE), projectId } } }
        }),
      setView: (view, page) =>
        set((s) => ({ scopes: { ...s.scopes, [page ?? scopeKey(s.page)]: { projectId: null, view } } })),
    }),
    {
      name: 'anemo-project',
      // Version 1: one choice per page. The single choice of before is not carried over:
      // every page starts at All projects.
      version: 1,
      migrate: () => ({ scopes: {} }),
      partialize: (s) => ({ scopes: s.scopes }),
    },
  ),
)

/** A page's choice (the current page's by default). */
export function useScopeChoice(page?: string): ScopeChoice {
  return useProjectStore((s) => s.scopes[page ?? scopeKey(s.page)] ?? DEFAULT_SCOPE)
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
