import { type RefObject, useEffect } from 'react'

/**
 * Closes a popover when something outside it scrolls. A popover stays attached to its
 * button, so scrolling the list behind it would otherwise drag it along and out of place,
 * while scrolling inside the popover itself (e.g. a tall menu in a short window) keeps it open.
 */
export function useCloseOnScroll(open: boolean, close: () => void, inside: RefObject<Node | null>) {
  useEffect(() => {
    if (!open) return
    const onScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && inside.current?.contains(target)) return
      close()
    }
    // Scroll events do not bubble; listening in the capture phase catches every scroller.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => window.removeEventListener('scroll', onScroll, { capture: true })
  }, [open, close, inside])
}
