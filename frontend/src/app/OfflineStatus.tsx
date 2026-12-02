/**
 * Offline (docs/specs/43-offline-copy.md): while the browser has no connection a small line
 * says so at the top, and, with "Keep a copy on this device", from when the shown data is.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { CloudOff } from 'lucide-react'
import { dateLocale, t } from '@/lib/i18n'
import { offlineCopyOn, offlineCopySavedAt } from '@/lib/offlineCopy'

const subscribe = (on: () => void) => {
  window.addEventListener('online', on)
  window.addEventListener('offline', on)
  return () => {
    window.removeEventListener('online', on)
    window.removeEventListener('offline', on)
  }
}

export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => navigator.onLine, () => true)
}

export function OfflineStatus() {
  const online = useOnline()
  const [savedAt, setSavedAt] = useState<number | null>(null)
  useEffect(() => {
    if (!online && offlineCopyOn()) void offlineCopySavedAt().then(setSavedAt)
  }, [online])
  if (online) return null
  const when = savedAt ? new Date(savedAt).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' }) : null
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-40 flex justify-center">
      <span className="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted shadow-float">
        <CloudOff aria-hidden className="h-3.5 w-3.5" />
        {when ? t('Offline: showing what this device kept at {time}', { time: when }) : t('Offline')}
      </span>
    </div>
  )
}
