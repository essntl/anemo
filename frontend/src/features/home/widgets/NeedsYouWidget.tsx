import { Link } from 'react-router'
import { AlarmClock, Brain, Clock, FileCheck2, Inbox, MessageCircleQuestion, Pin, PinOff, ShieldQuestion, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { levelTone, signalIcon } from '@/features/attention/SignalIcon'
import { t } from '@/lib/i18n'
import type { WidgetLayout } from '../layout'
import { needsChips } from '../needsChips'
import { type NeedsRow, useNeedsYou } from '../useNeedsYou'
import { ROWS } from './rows'
import { MoreLink, WidgetHeader } from './parts'

const tone = (kind: NeedsRow['kind']) => (kind === 'overdue' || kind === 'automation' ? 'text-error' : kind === 'update' ? 'text-accent' : 'text-warning')
const rowTone = (r: NeedsRow) => (r.signal ? levelTone(r.signal) : tone(r.kind))
const rowIcon = (r: NeedsRow) => (r.signal ? signalIcon(r.signal) : ICON[r.kind])

const ICON: Record<NeedsRow['kind'], ReactNode> = {
  approval: <ShieldQuestion />,
  question: <MessageCircleQuestion />,
  review: <FileCheck2 />,
  memory: <Brain />,
  automation: <Clock />,
  overdue: <AlarmClock />,
  update: <Sparkles />,
  signal: <Inbox />,
}

/**
 * Needs you: approvals, questions, reviews, memory suggestions, failed automations, overdue
 * tasks. A row each; on a phone a chip per kind ("3 overdue", "9 memories"), which carry
 * the counts themselves (no badge), and no pin: there it always hides when empty.
 */
export function NeedsYouWidget({ item, onPin, phone = false }: { item: WidgetLayout; onPin: (pinned: boolean) => void; phone?: boolean }) {
  const { rows } = useNeedsYou()
  const n = ROWS[item.h] + 1
  if (phone) return <NeedsYouChips rows={rows} />
  return (
    <>
      <WidgetHeader title={t('Needs you')} icon={<Inbox />}>
        {rows.length > 0 && <span className="rounded-full bg-warning px-2 py-0.5 text-xs font-semibold text-white">{rows.length}</span>}
        <button type="button" onClick={() => onPin(!item.pinned)} aria-pressed={!!item.pinned}
          aria-label={item.pinned ? t('Hide when there is nothing') : t('Keep showing when there is nothing')}
          title={item.pinned ? t('Pinned: shown even when empty') : t('Hidden when there is nothing')}
          className={cn('press flex h-8 w-8 items-center justify-center rounded-full hover:bg-surface-hover pointer-coarse:h-10 pointer-coarse:w-10 relative touch-target', item.pinned ? 'text-accent' : 'text-muted')}>
          {item.pinned ? <Pin className="h-4 w-4" /> : <PinOff className="h-4 w-4" />}
        </button>
      </WidgetHeader>
      <div className="flex-1 px-2 pb-3">
        {rows.length === 0 && <p className="px-2 py-2 text-sm text-muted">{t('Nothing needs you right now.')}</p>}
        <ul>
          {rows.slice(0, n).map((r) => (
            <li key={r.key}>
              <Link to={r.to} className="flex items-center gap-2.5 rounded-control px-2 py-1.5 press-row">
                <span className={cn('shrink-0 [&>svg]:h-4 [&>svg]:w-4', rowTone(r))}>{rowIcon(r)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium">{r.title}</span>
                  {r.detail && <span className="block truncate text-xs text-muted">{r.detail}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <MoreLink to="/notifications" count={rows.length - n} />
      </div>
    </>
  )
}

function NeedsYouChips({ rows }: { rows: NeedsRow[] }) {
  const chips = needsChips(rows)
  return (
    <>
      <WidgetHeader title={t('Needs you')} icon={<Inbox />} to="/notifications" />
      <div className="px-3.5 pb-2.5">
        {/* Shown empty only while editing the layout. */}
        {chips.length === 0 && <p className="py-1 text-sm text-muted">{t('Nothing needs you right now.')}</p>}
        <ul className="flex flex-wrap gap-1.5" aria-label={t('Needs you')}>
          {chips.map((c) => (
            <li key={c.kind}>
              <Link to={c.to} data-testid="needs-chip"
                className="press flex h-8 items-center gap-1.5 rounded-full border border-border/50 bg-surface-2/60 pl-2.5 pr-3 text-xs font-medium tabular-nums hover:bg-surface-hover">
                <span className={cn('shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5', tone(c.kind))} aria-hidden>{ICON[c.kind]}</span>
                {c.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </>
  )
}
