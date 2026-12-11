import { today } from '@/features/tasks/dates'
import { parseCapture, withDefaultDay } from './parse'

type ProjectChoice = { id: string; name: string; archived?: boolean }

/** Both entry points preview and save the same interpretation. An ambiguous
 * +prefix stays in the title instead of choosing a project by list order. */
export function readCapture(text: string, projects: ProjectChoice[] = [], ignored = new Set<string>(), now = today()) {
  let parsed = parseCapture(text, now, ignored)
  const name = parsed.project?.toLowerCase()
  const matches = name ? projects.filter((p) => !p.archived && p.name.toLowerCase().startsWith(name)) : []
  const exact = matches.filter((p) => p.name.toLowerCase() === name)
  const project = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined
  const token = parsed.parts.find((part) => part.kind === 'project')
  if (token && !project) parsed = parseCapture(text, now, new Set([...ignored, token.id]))
  parsed = withDefaultDay(parsed, now)
  const task = {
    title: parsed.title, due_date: parsed.date, due_time: parsed.time, priority: parsed.priority,
    tags: parsed.tags, rrule: parsed.rrule, remind_minutes: parsed.remind,
    estimate_minutes: parsed.minutes, project_id: project?.id ?? null,
  }
  return { parsed, project, task }
}
