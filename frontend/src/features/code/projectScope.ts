/**
 * Which Anemo project a Claude Code job belongs to, for the shared project chip (spec 30
 * §1). A job knows only its repository's folder name (`project`, e.g. "anemo"); it belongs
 * to the Anemo project of that name or slug, compared without case. Uncategorized holds
 * the jobs of repositories that match no project.
 */
import type { Scope } from '@/app/projectStore'

interface Named {
  name: string
  slug?: string | null
  archived?: boolean
}

const norm = (s: string) => s.trim().toLowerCase()

/** The repository name's project, if one has that name or slug. */
export function projectOfRepo<P extends Named>(repo: string, projects: readonly P[]): P | undefined {
  const r = norm(repo)
  return projects.find((p) => !p.archived && (norm(p.name) === r || (p.slug ? norm(p.slug) === r : false)))
}

/** Whether a job of repository `repo` is shown under `scope`. */
export function repoInScope(repo: string, scope: Scope, projects: readonly (Named & { id: string })[]): boolean {
  if (scope.kind === 'all') return true
  const owner = projectOfRepo(repo, projects)
  return scope.kind === 'project' ? owner?.id === scope.project.id : !owner
}
