import { useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { useNavigate } from 'react-router'
import { Check, ChevronDown, CircleDashed, Layers, Settings2 } from 'lucide-react'
import { useProjects } from '@/features/tasks/api'
import { cn } from '@/lib/cn'
import { useProjectStore, useScope } from './projectStore'
import { t } from '@/lib/i18n'

const ITEM =
  'flex min-h-9 w-full items-center gap-2.5 rounded-control px-2.5 py-1 text-left text-base hover:bg-surface-hover pointer-coarse:min-h-12 pointer-coarse:text-lg'
const DOT = 'block h-2 w-2 shrink-0 rounded-full'
const SEPARATOR = 'mx-1 my-1.5 h-px bg-border'

function Choice({ checked, mark, label, hint, onSelect }: {
  checked: boolean
  mark: ReactNode
  label: string
  hint?: string
  onSelect: () => void
}) {
  return (
    <button type="button" role="menuitemradio" aria-checked={checked} aria-label={label} className={ITEM} onClick={onSelect}>
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted [&>svg]:h-4 [&>svg]:w-4">{mark}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && !checked && <span className="shrink-0 text-xs text-subtle">{hint}</span>}
      {checked && <Check className="h-4 w-4 shrink-0 text-accent" />}
    </button>
  )
}

/**
 * What a page shows, as one button that names it and opens the choices: All projects
 * (the default), Uncategorized (only what is in no project), or one project. Each page
 * keeps its own choice (projectStore).
 * It is the first chip of the page's row of filters (<PageChips>).
 */
export function ScopeControl({ className }: { className?: string }) {
  const navigate = useNavigate()
  const projects = useProjects()
  const scope = useScope()
  const setProjectId = useProjectStore((s) => s.setProjectId)
  const setView = useProjectStore((s) => s.setView)
  // The page has wandered off the chosen project (Files out of its folder): dimmed, and a tap goes back.
  const back = useProjectStore((s) => s.chipBack)
  const [open, setOpen] = useState(false)
  const active = (projects.data ?? []).filter((p) => !p.archived)
  const current = scope.kind === 'project' ? scope.project : null
  const label = current?.name ?? (scope.kind === 'all' ? t('All projects') : t('Uncategorized'))
  const mark = current
    ? <span className={DOT} style={{ backgroundColor: current.color }} />
    : scope.kind === 'all' ? <Layers /> : <CircleDashed />
  const choose = (pick: () => void) => {
    pick()
    setOpen(false)
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* A pill as tall as the page's other filter pills; the area that takes a tap reaches a little past it on touch screens. */}
      <Popover.Trigger asChild>
          <button type="button"
            aria-label={back && current ? t('Back to {project}', { project: current.name }) : t('Showing {what}', { what: label })}
            title={back && current ? t('Back to {project}', { project: current.name }) : t('Choose what is shown: what is in no project, everything, or one project')}
            data-away={back ? 'true' : undefined}
            onClick={(e) => {
              // Away from the project's place: one tap brings you back (the list opens from there).
              if (!back) return
              e.preventDefault()
              back()
            }}
            className={cn('relative flex h-8 min-w-0 max-w-48 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium text-muted transition-colors',
              'hover:border-border-strong hover:text-text pointer-coarse:before:absolute pointer-coarse:before:-inset-2',
              back && 'border-dashed opacity-60 hover:opacity-100',
              open && 'border-border-strong text-text', className)}>
            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5">{mark}</span>
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-180')} />
          </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12}
          className="pop z-50 max-h-[var(--radix-popover-content-available-height)] w-64 overflow-y-auto rounded-card border border-border bg-card p-1.5 shadow-float">
          <div role="menu" aria-label={t('Show')}>
            <Choice checked={scope.kind === 'all'} mark={<Layers />} label={t('All projects')} hint={t('Everything')}
              onSelect={() => choose(() => setView('all'))} />
            <Choice checked={scope.kind === 'uncategorized'} mark={<CircleDashed />} label={t('Uncategorized')} hint={t('In no project')}
              onSelect={() => choose(() => setView('uncategorized'))} />
            <div aria-hidden className={SEPARATOR} />
            {active.length > 0 && <div aria-hidden className="px-2.5 pb-1 pt-0.5 text-xs font-semibold uppercase tracking-wider text-subtle">{t('Projects')}</div>}
            {active.map((p) => (
              <Choice key={p.id} checked={p.id === current?.id} mark={<span className={DOT} style={{ backgroundColor: p.color }} />} label={p.name}
                onSelect={() => choose(() => setProjectId(p.id))} />
            ))}
            <button type="button" role="menuitem" className={cn(ITEM, 'text-muted hover:text-text')}
              onClick={() => { setOpen(false); void navigate('/projects') }}>
              <Settings2 className="h-4 w-4 shrink-0" />
              {active.length ? t('Manage projects…') : t('Create a project…')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
