/**
 * What a signal says, in the app's language: the server sends its kind and facts
 * (`params`), and the reason is written here (its own `reason` is English, for agents).
 */
import { dateLocale, plural, t } from '@/lib/i18n'
import { formatMinutes } from '@/features/focus/api'
import type { Signal } from './api'

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
const time = (iso: string) => new Date(iso).toLocaleString(dateLocale(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })

export function signalReason(s: Signal): string {
  const p = s.params ?? {}
  switch (s.kind) {
    case 'risk':
      return t('{left} left, {free} free before {day}', { left: formatMinutes(Number(p.left)), free: formatMinutes(Number(p.free)), day: day(String(p.due)) })
    case 'follow_up':
      return t('Waiting for someone: time to follow up')
    case 'stale':
      return plural(Number(p.days), 'High priority, untouched for {n} day', 'High priority, untouched for {n} days')
    case 'conflict':
      return t('Overlaps “{other}” at {time}', { other: String(p.other), time: time(String(p.at)) })
    case 'review':
      return t('A pull request is ready for review')
    case 'prep':
      return t('Starts in {minutes} min: {documents} documents and {tasks} tasks linked', { minutes: Number(p.minutes), documents: Number(p.documents), tasks: Number(p.tasks) })
    case 'offline':
      return t('Offline: not seen for {hours} h', { hours: Number(p.hours) })
    default:
      return s.reason // a provider's own (a plugin's), as it wrote it
  }
}
