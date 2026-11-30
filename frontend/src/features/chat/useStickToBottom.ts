import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { recallScroll, rememberScroll, scrollRestorer } from '@/lib/scrollMemory'

/** Closer to the bottom than this counts as being at the bottom. */
const NEAR = 80

/** Keeps the view pinned to the bottom while new text streams in, unless the user scrolled
 * up. It follows when `dep` changes, and when `follow` is called (by a streaming message
 * that re-renders on its own, without the page).
 *
 * `memoryKey` (e.g. `chat:<id>`): a chat left scrolled up opens there again (lib/scrollMemory.ts,
 * spec 30); one left at the bottom opens at the bottom, as before. The place kept is the distance
 * from the end: a chat opens with its last messages and draws the older ones above them
 * afterwards, so a distance from the top, put back before they are there, landed far below
 * where the chat was left (G D then G M, Artem 30 Nov). */
export function useStickToBottom(dep: unknown, memoryKey?: string) {
  const ref = useRef<HTMLDivElement>(null)
  const pinned = useRef(memoryKey ? recallScroll(memoryKey) === undefined : true)
  const restorer = useRef(scrollRestorer(memoryKey, undefined, true))
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onScroll = () => {
      const fromEnd = el.scrollHeight - el.scrollTop - el.clientHeight
      pinned.current = fromEnd < NEAR
      // While it is being put back, its own scrolling is not the user's.
      if (memoryKey && !restorer.current.pending) rememberScroll(memoryKey, pinned.current ? null : fromEnd)
    }
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [memoryKey])
  const follow = useCallback(() => {
    const el = ref.current
    if (!el) return
    if (restorer.current.pending) {
      // Not tall enough yet to go back where it was: wait for more.
      if (!restorer.current.restore(el)) return
      // Back where it was: stay. Given up (it never got that tall): the bottom, as by default.
      if (Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop - (recallScroll(memoryKey ?? '') ?? -10)) < 2) return
      if (memoryKey) rememberScroll(memoryKey, null)
      pinned.current = true
    }
    if (pinned.current) el.scrollTop = el.scrollHeight
  }, [memoryKey])
  useLayoutEffect(follow, [dep, follow])
  return { ref, follow }
}
