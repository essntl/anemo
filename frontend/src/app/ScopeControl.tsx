import { useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { useNavigate } from 'react-router'
import { Check, ChevronDown, ChevronsUpDown, CircleDashed, Layers, Settings2 } from 'lucide-react'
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
 * keeps its own choice (projectStore); `page` picks another page's than the current one.
 *
 * `chip` is the small pill next to a page's title in the top bar. `field` is the
 * full-width button at the top of the phone menu (which lists the chats: `page="chats"`).
 */
export function ScopeControl({ variant = 'chip', page, className, onNavigate }: {
  variant?: 'field' | 'chip'
  page?: string
  className?: string
  onNavigate?: () => void
}) {
  const navigate = useNavigate()
  const projects = useProjects()
  const scope = useScope(page)
  const setProjectId = useProjectStore((s) => s.setProjectId)
  const setView = useProjectStore((s) => s.setView)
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
      <Popover.Trigger asChild>
        {variant === 'field' ? (
          <button type="button" aria-label={t('Showing {what}', { what: label })} title={t('Choose what is shown: what is in no project, everything, or one project')}
            className={cn('flex h-9 w-full shrink-0 items-center gap-2.5 rounded-control border border-border bg-surface-2 px-2.5 text-left text-base font-medium',
              'hover:border-border-strong pointer-coarse:h-11 pointer-coarse:text-lg', className)}>
            <span className="flex h-4 w-4 shrink-0 items-center justify-center text-muted [&>svg]:h-4 [&>svg]:w-4">{mark}</span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-subtle" />
          </button>
        ) : (
          // A pill as tall as a small button; the area that takes a tap reaches a little past it on touch screens.
          // On a phone the title needs the room: the pill is its mark alone (the name is in its label).
          <button type="button" aria-label={t('Showing {what}', { what: label })} title={t('Choose what is shown: what is in no project, everything, or one project')}
            className={cn('relative flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-full border border-border px-2.5 text-sm font-medium text-muted transition-colors max-md:shrink-0 md:shrink',
              'hover:border-border-strong hover:text-text pointer-coarse:before:absolute pointer-coarse:before:-inset-2',
              open && 'border-border-strong text-text', className)}>
            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-3.5 [&>svg]:w-3.5">{mark}</span>
            <span className="min-w-0 truncate max-md:hidden">{label}</span>
            <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-180')} />
          </button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={6} collisionPadding={12}
          className={cn('pop z-50 max-h-[var(--radix-popover-content-available-height)] overflow-y-auto rounded-card border border-border bg-card p-1.5 shadow-float',
            variant === 'field' ? 'w-[var(--radix-popover-trigger-width)] min-w-56' : 'w-64')}>
          <div role="menu" aria-label={t('Show')}>
            <Choice checked={scope.kind === 'all'} mark={<Layers />} label={t('All projects')} hint={t('Everything')}
              onSelect={() => choose(() => setView('all', page))} />
            <Choice checked={scope.kind === 'uncategorized'} mark={<CircleDashed />} label={t('Uncategorized')} hint={t('In no project')}
              onSelect={() => choose(() => setView('uncategorized', page))} />
            <div aria-hidden className={SEPARATOR} />
            {active.length > 0 && <div aria-hidden className="px-2.5 pb-1 pt-0.5 text-xs font-semibold uppercase tracking-wider text-subtle">{t('Projects')}</div>}
            {active.map((p) => (
              <Choice key={p.id} checked={p.id === current?.id} mark={<span className={DOT} style={{ backgroundColor: p.color }} />} label={p.name}
                onSelect={() => choose(() => setProjectId(p.id, page))} />
            ))}
            <button type="button" role="menuitem" className={cn(ITEM, 'text-muted hover:text-text')}
              onClick={() => { setOpen(false); onNavigate?.(); void navigate('/projects') }}>
              <Settings2 className="h-4 w-4 shrink-0" />
              {active.length ? t('Manage projects…') : t('Create a project…')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
