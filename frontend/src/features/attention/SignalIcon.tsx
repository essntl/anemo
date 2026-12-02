import { Bell, CalendarClock, CalendarX2, Flag, GitPullRequest, Hourglass, Reply, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Signal } from './api'

const ICONS: Record<string, ReactNode> = {
  risk: <Hourglass />,
  follow_up: <Reply />,
  stale: <Flag />,
  conflict: <CalendarX2 />,
  review: <GitPullRequest />,
  offline: <WifiOff />,
  prep: <CalendarClock />,
}

/** A signal's icon by its kind (a provider's own: a bell). */
export const signalIcon = (s: Signal): ReactNode => ICONS[s.kind] ?? <Bell />

/** The text colour of a level: urgent red, today amber, for your information muted. */
export const levelTone = (s: Signal) => (s.level === 'urgent' ? 'text-error' : s.level === 'today' ? 'text-warning' : 'text-muted')

/** The soft badge of a level (the Inbox's row icon). */
export const levelBadge = (s: Signal) => (s.level === 'urgent' ? 'bg-error/12 text-error' : s.level === 'today' ? 'bg-warning/12 text-warning' : 'bg-surface-2 text-muted')
