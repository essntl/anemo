import { useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router'

/**
 * Routes share a main scroller. New pages start at the top, browser Back/Forward
 * restore their entry, and same-page filters keep the current position.
 * Editors, chats and other nested scrollers manage their own position.
 */
export function usePageScroll() {
  const { key, pathname, hash } = useLocation()
  const navigation = useNavigationType()
  const main = useRef<HTMLElement>(null)
  const history = useRef(new Map<string, number>())
  const previous = useRef<string | null>(null)
  const sectionList = useRef(0)

  useLayoutEffect(() => {
    const el = main.current
    if (!el) return
    const positions = history.current
    if (previous.current !== pathname && !hash) {
      const backToSections = pathname === '/settings' && previous.current?.startsWith('/settings/')
      el.scrollTop = navigation === 'POP' ? positions.get(key) ?? 0 : backToSections ? sectionList.current : 0
    }
    previous.current = pathname
    const remember = () => {
      if (pathname === '/settings') sectionList.current = el.scrollTop
      positions.set(key, el.scrollTop)
      if (positions.size > 60) positions.delete(positions.keys().next().value!)
    }
    remember()
    el.addEventListener('scroll', remember, { passive: true })
    return () => el.removeEventListener('scroll', remember)
  }, [key, navigation, pathname, hash])

  return main
}
