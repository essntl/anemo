/**
 * The sub-agents of a thread (agents.ts): a list of "Main" and every sub-agent, with its
 * state, time and number of tool calls. Picking one shows only its events in the thread
 * (`?agent=<call id>` in the address, so a reload keeps it).
 *
 *  - `AgentBar`: a full-width row under the thread's top bar that names the agent shown
 *    and opens the list (a popup from `md` up, a sheet along the bottom edge on a phone).
 */
import { type ReactNode, useCallback, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Ban, CheckCircle2, ChevronDown, Loader2, Network, XCircle } from 'lucide-react'
import { Elapsed } from '@/components/ui/Elapsed'
import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/cn'
import { formatDuration } from '@/lib/format'
import { msg, plural, t } from '@/lib/i18n'
import { type AgentInfo, type AgentStatus, MAIN, agentDurationMs } from './agents'
import type { ThreadAgent } from './agentNav'

const STATUS: Record<AgentStatus, { label: string; className: string }> = {
  running: { label: msg('Running'), className: 'text-tool-running' },
  done: { label: msg('Done'), className: 'text-tool-ok' },
  failed: { label: msg('Failed'), className: 'text-error' },
  stopped: { label: msg('Stopped'), className: 'text-muted' },
}

/** The agent's state as an icon (a spinner while it runs), with its name for screen readers. */
export function AgentStatusIcon({ status, className }: { status: AgentStatus; className?: string }) {
  const s = STATUS[status]
  const Icon = status === 'running' ? Loader2 : status === 'done' ? CheckCircle2 : status === 'failed' ? XCircle : Ban
  return (
    <Icon role="img" aria-label={t(s.label)}
      className={cn('h-3.5 w-3.5 shrink-0', s.className, status === 'running' && 'animate-spin', className)} />
  )
}

/** "1 m 05 s · 12 tool calls": a running agent's time counts up. */
export function AgentFacts({ agent }: { agent: AgentInfo }) {
  const ms = agent.status === 'running' ? undefined : agentDurationMs(agent)
  return (
    <span className="tabular-nums">
      {agent.status === 'running' && agent.startedAt ? <Elapsed since={agent.startedAt} />
        : ms !== undefined ? formatDuration(ms / 1000) : null}
      {(agent.status === 'running' ? agent.startedAt : ms !== undefined) ? ' · ' : ''}
      {plural(agent.toolCalls, '{n} tool call', '{n} tool calls')}
    </span>
  )
}

function Row({ active, onClick, depth, icon, title, children }: {
  active: boolean; onClick: () => void; depth: number; icon: ReactNode; title: string; children?: ReactNode
}) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'true' : undefined} title={title}
      style={{ paddingLeft: `${0.5 + Math.min(depth, 4) * 0.875}rem` }}
      className={cn('flex w-full min-w-0 items-start gap-2 rounded-control py-1.5 pr-2 text-left text-sm pointer-coarse:py-2.5',
        active ? 'bg-accent-soft text-text' : 'press-row')}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate', active && 'font-medium')}>{title}</span>
        {children && <span className="block truncate text-xs text-muted">{children}</span>}
      </span>
    </button>
  )
}

/** "Main" and the sub-agents (in `agentTree` order), the selected one marked. */
export function AgentList({ agents, selected, onSelect }: { agents: readonly ThreadAgent[]; selected: string; onSelect: (agent: string) => void }) {
  const running = agents.filter((a) => a.status === 'running').length
  return (
    <div role="list" aria-label={t('Agents')} className="space-y-0.5">
      <div role="listitem">
        <Row active={selected === MAIN} onClick={() => onSelect(MAIN)} depth={0} title={t('Main agent')}
          icon={<Network aria-hidden="true" className="h-3.5 w-3.5 text-muted" />}>
          {running > 0 ? plural(running, '{n} sub-agent running', '{n} sub-agents running') : plural(agents.length, '{n} sub-agent', '{n} sub-agents')}
        </Row>
      </div>
      {agents.map((a) => (
        <div role="listitem" key={a.id}>
          <Row active={selected === a.id} onClick={() => onSelect(a.id)} depth={a.depth} title={a.description}
            icon={<AgentStatusIcon status={a.status} />}>
            {a.type && <span className="font-mono">{a.type} · </span>}
            <AgentFacts agent={a} />
          </Row>
        </div>
      ))}
    </div>
  )
}

/**
 * The agent shown, as a full-width row under the thread's top bar (every screen size): its
 * state, its name, and how many sub-agents the thread has. A tap opens the list: a popup the
 * width of the row from `md` up, a sheet along the bottom edge on a phone. It replaced a
 * column right of the thread (which squeezed the thread beside the job list) and a small
 * dropdown in the top bar (which crowded the bar and scrolled sideways on a phone).
 */
export function AgentBar({ agents, selected, onSelect }: { agents: readonly ThreadAgent[]; selected: string; onSelect: (agent: string) => void }) {
  const [open, setOpen] = useState(false)
  const desktop = useMediaQuery(DESKTOP)
  const contentRef = useRef<HTMLDivElement>(null)
  useCloseOnScroll(open && desktop, useCallback(() => setOpen(false), []), contentRef)
  const current = agents.find((a) => a.id === selected)
  const running = agents.filter((a) => a.status === 'running').length
  const pick = (agent: string) => {
    setOpen(false)
    onSelect(agent)
  }
  const trigger = (
    <button type="button" aria-label={t('Agent: {name}', { name: current?.description ?? t('Main agent') })} aria-haspopup="dialog" aria-expanded={open}
      className="relative touch-target flex h-10 w-full min-w-0 items-center gap-2 border-b border-border px-3 text-left text-sm press-row md:px-4 pointer-coarse:h-11">
      {current ? <AgentStatusIcon status={current.status} />
        : <Network aria-hidden="true" className={cn('h-3.5 w-3.5 shrink-0', running ? 'text-tool-running' : 'text-muted')} />}
      <span className="min-w-0 flex-1 truncate font-medium">{current?.description ?? t('Main agent')}</span>
      <span className="shrink-0 text-xs text-muted tabular-nums">
        {running > 0 ? plural(running, '{n} sub-agent running', '{n} sub-agents running') : plural(agents.length, '{n} sub-agent', '{n} sub-agents')}
      </span>
      <ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0 text-subtle transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
    </button>
  )
  const list = <AgentList agents={agents} selected={selected} onSelect={pick} />

  if (!desktop) {
    return (
      <RadixDialog.Root open={open} onOpenChange={setOpen}>
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fade fixed inset-0 z-50 bg-black/30" />
          <RadixDialog.Content aria-describedby={undefined}
            className="sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col rounded-t-panel border border-border bg-card px-2 pt-3 shadow-float focus:outline-none pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <RadixDialog.Title className="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-subtle">{t('Agents')}</RadixDialog.Title>
            <div className="min-h-0 overflow-y-auto">{list}</div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    )
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={contentRef} align="start" sideOffset={4} collisionPadding={12} aria-label={t('Agents')}
          className="pop z-50 max-h-[min(28rem,var(--radix-popover-content-available-height))] w-[min(var(--radix-popover-trigger-width),36rem)] overflow-y-auto rounded-card border border-border bg-card p-1.5 shadow-float">
          {list}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
