import { type MouseEvent, useEffect } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router'

/**
 * The addresses of this tab's history entries, by their place in the history (React
 * Router keeps that place as `idx` in `history.state`). Kept in memory, so after a
 * reload what came before is unknown, and a back button then just follows its link.
 */
const trail: string[] = []

function placeNow(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx
  return typeof idx === 'number' ? idx : null
}

/** Notes every page the app goes to (mounted once, in AppLayout). */
export function useHistoryTrail(): void {
  const { pathname, search, key } = useLocation()
  const type = useNavigationType()
  useEffect(() => {
    const idx = placeNow()
    if (idx === null) return
    // A new page cuts off what was ahead of it (the pages one went back from).
    if (type === 'PUSH') trail.length = idx
    trail[idx] = pathname + search
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per history entry
  }, [key])
}

/** The address of the history entry before this one, when the app was there. */
export function previousAddress(): string | undefined {
  const idx = placeNow()
  return idx !== null && idx > 0 ? trail[idx - 1] : undefined
}

/** For tests: forgets every page noted. */
export function clearHistoryTrail(): void {
  trail.length = 0
}

/**
 * A phone's back button (list → detail, spec 28 §3) is a link to the list, but where the
 * page before was that list (`accepts` says which addresses count), it goes back in the
 * history instead: the list comes back as it was, and the system's back gesture after it
 * doesn't lead to the detail again. Returns the link's onClick.
 *
 *   <Link to="/documents" onClick={useBackLink((a) => a === '/documents')}>
 */
export function useBackLink(accepts: (address: string) => boolean): (e: MouseEvent) => void {
  const navigate = useNavigate()
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const previous = previousAddress()
    if (previous === undefined || !accepts(previous)) return
    e.preventDefault()
    void navigate(-1)
  }
}
