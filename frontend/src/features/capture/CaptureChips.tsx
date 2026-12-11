import { X } from 'lucide-react'
import { formatDay } from '@/features/tasks/dates'
import { t } from '@/lib/i18n'
import type { Capture, Part } from './parse'

/** How a recognised part reads on its chip. */
function chipLabel(part: Part, c: Capture): string {
  switch (part.kind) {
    case 'day': return c.date ? formatDay(c.date) : part.text
    case 'time': return c.time ?? part.text
    case 'length': return `~${c.minutes} min`
    case 'priority': return [t('Low'), t('Medium'), t('High')][c.priority - 1] ?? part.text
    case 'reminder': return t('Remind {n} min before', { n: c.remind ?? 0 })
    default: return part.text
  }
}

export function CaptureChips({ parsed, project, tagsOnly, onIgnore }: {
  parsed: Capture
  project?: string
  tagsOnly?: boolean
  onIgnore: (id: string) => void
}) {
  const parts = parsed.parts.filter((p) => !tagsOnly || p.kind === 'tag')
  const implicitDate = !tagsOnly && parsed.date && !parts.some((p) => p.kind === 'day') ? parsed.date : null
  if (!parts.length && !implicitDate) return null
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t('Understood')} data-testid="capture-chips">
      {implicitDate && (
        <li className="flex items-center rounded-full bg-surface-2 px-2.5 py-1 text-sm text-text">{formatDay(implicitDate)}</li>
      )}
      {parts.map((p, i) => (
        <li key={p.id + i} className="max-w-full">
          <button type="button" aria-label={t('Keep “{text}” in the title', { text: p.text })}
            onClick={() => onIgnore(p.id)}
            className="press flex max-w-full items-center gap-1.5 rounded-full bg-accent-soft py-1 pl-2.5 pr-2 text-sm text-text hover:bg-surface-hover pointer-coarse:min-h-9">
            <span className="truncate">
              {p.kind === 'project' ? project : chipLabel(p, parsed)}
            </span>
            <X aria-hidden className="size-3.5 shrink-0 text-muted" />
          </button>
        </li>
      ))}
    </ul>
  )
}
