import { useEffect, useRef } from 'react'
import { islandAlert } from '@/features/island/alerts'
import { useAttention } from './api'
import { signalReason } from './text'

/**
 * Needs you in the Island (docs/specs/38-needs-you.md): a signal that comes up while the
 * app is open shows for a moment. Urgent ones at once; today's wait for the break while a
 * focus session runs (`deferrable`: "3 things came in while you focused"); the "for your
 * information" ones only wait in Needs you. What is there when the app opens is not
 * alerted (it is in Needs you already).
 */
export function useAttentionAlerts() {
  const feed = useAttention()
  const seen = useRef<Set<string> | null>(null)
  useEffect(() => {
    if (!feed.data) return
    if (seen.current === null) {
      seen.current = new Set(feed.data.map((s) => s.key))
      return
    }
    for (const s of feed.data) {
      if (seen.current.has(s.key)) continue
      seen.current.add(s.key)
      if (s.level === 'fyi') continue
      islandAlert({
        key: `attention-${s.key}`, title: s.title, body: signalReason(s), icon: 'warning', link: s.link,
        tone: s.level === 'urgent' ? 'error' : 'warning', deferrable: s.level !== 'urgent',
      })
    }
  }, [feed.data])
}
