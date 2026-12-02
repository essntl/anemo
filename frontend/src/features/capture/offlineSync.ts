import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/api/client'
import { toast } from '@/components/ui/toast'
import { flushCaptures, offlineCopyOn, type QueuedCapture } from '@/lib/offlineCopy'
import { plural } from '@/lib/i18n'

/** Send one queued capture: sent, refused for good (a 4xx: it would never go), or offline. */
async function send(item: QueuedCapture): Promise<'sent' | 'refused' | 'offline'> {
  try {
    const { error, response } = await api.POST('/api/tasks', { body: item.body as never })
    if (!error) return 'sent'
    return response.status >= 400 && response.status < 500 ? 'refused' : 'offline'
  } catch (err) {
    return err instanceof ApiError && err.status < 500 ? 'refused' : 'offline'
  }
}

/**
 * Captures made offline (lib/offlineCopy.ts) go when the connection is back: when the app
 * opens and on each "online" event. Rules: in the order they were made; one the server
 * refuses (it would never be taken) is dropped, not retried forever; captures only create,
 * so nothing can overwrite a change made elsewhere.
 */
export function useOfflineSync() {
  const qc = useQueryClient()
  useEffect(() => {
    const flush = () => {
      if (!navigator.onLine || !offlineCopyOn()) return
      void flushCaptures(send).then((sent) => {
        if (sent === 0) return
        void qc.invalidateQueries({ queryKey: ['tasks'] })
        toast({ message: plural(sent, 'Sent {n} capture made offline.', 'Sent {n} captures made offline.') })
      })
    }
    flush()
    window.addEventListener('online', flush)
    return () => window.removeEventListener('online', flush)
  }, [qc])
}
