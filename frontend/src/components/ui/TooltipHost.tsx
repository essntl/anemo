import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/*
 * Tooltips for icon-only buttons, everywhere at once (spec 30 follow-up). A button or link
 * that shows no text of its own (an icon: Full width, Trash, ⋯, a toolbar button) gets a
 * small label under it with its name, its aria-label (or title), when a mouse rests on it or
 * the keyboard moves focus to it. Never on touch: a long press there means something else.
 *
 * One host for the whole app (mounted in app/App.tsx) instead of a wrapper around each
 * button: icon buttons are drawn by Button, ActionMenu, PageHeader and by hand in many
 * features, and every one of them gets the same tooltip, including ones added later.
 * The browser's own `title` popup is held back while ours shows, so there is never two.
 */

const SHOW_AFTER_MS = 450
/** Moving from one icon to the next soon after: the next tooltip shows at once. */
const STILL_WARM_MS = 400

type Tip = { label: string; x: number; y: number; below: boolean }

/** The name of an icon-only control, or null when it shows text (or has no name). */
export function iconOnlyLabel(el: Element): string | null {
  const label = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? el.getAttribute('data-tooltip-title')
  if (!label?.trim()) return null
  if (el.closest('[data-no-tooltip]')) return null
  // Visible text, not counting text only for screen readers.
  let text = el.textContent ?? ''
  for (const hidden of el.querySelectorAll('.sr-only')) text = text.replace(hidden.textContent ?? '', '')
  return text.trim() === '' ? label.trim() : null
}

function controlOf(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('button, a[href], [role="button"]') : null
}

export function TooltipHost() {
  const [tip, setTip] = useState<Tip | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Centred under (or over) the control, then kept inside the window by its measured width.
  useLayoutEffect(() => {
    const el = box.current
    if (!el || !tip) return
    const width = el.offsetWidth
    el.style.left = `${Math.min(Math.max(tip.x - width / 2, 8), window.innerWidth - width - 8)}px`
  }, [tip])

  useEffect(() => {
    let timer = 0
    let current: HTMLElement | null = null
    let hiddenAt = 0

    const restoreTitle = (el: HTMLElement | null) => {
      const title = el?.getAttribute('data-tooltip-title')
      if (el && title !== null && title !== undefined) {
        el.setAttribute('title', title)
        el.removeAttribute('data-tooltip-title')
      }
    }
    const hide = () => {
      window.clearTimeout(timer)
      if (current) hiddenAt = Date.now()
      restoreTitle(current)
      current = null
      setTip(null)
    }
    const show = (el: HTMLElement) => {
      const label = iconOnlyLabel(el)
      if (!label) return
      hide()
      current = el
      // No browser popup on top of ours.
      const title = el.getAttribute('title')
      if (title !== null) {
        // Its name stays: a control named only by its title keeps it as its aria-label.
        if (!el.hasAttribute('aria-label')) el.setAttribute('aria-label', title)
        el.setAttribute('data-tooltip-title', title)
        el.removeAttribute('title')
      }
      const place = () => {
        if (current !== el || !el.isConnected) return
        const r = el.getBoundingClientRect()
        const below = r.bottom + 36 < window.innerHeight
        setTip({ label, x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below })
      }
      const warm = Date.now() - hiddenAt < STILL_WARM_MS
      timer = window.setTimeout(place, warm ? 0 : SHOW_AFTER_MS)
    }

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return
      const el = controlOf(e.target)
      if (el === current) return
      if (el) show(el)
      else if (current) hide()
    }
    const onOut = (e: PointerEvent) => {
      if (current && !current.contains(e.relatedTarget as Node | null)) hide()
    }
    const onFocus = (e: FocusEvent) => {
      const el = controlOf(e.target)
      if (el && el.matches(':focus-visible')) show(el)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide()
    }

    document.addEventListener('pointerover', onOver)
    document.addEventListener('pointerout', onOut)
    document.addEventListener('pointerdown', hide, true)
    document.addEventListener('focusin', onFocus)
    document.addEventListener('focusout', hide)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('blur', hide)
    return () => {
      hide()
      document.removeEventListener('pointerover', onOver)
      document.removeEventListener('pointerout', onOut)
      document.removeEventListener('pointerdown', hide, true)
      document.removeEventListener('focusin', onFocus)
      document.removeEventListener('focusout', hide)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('blur', hide)
    }
  }, [])

  if (!tip) return null
  return createPortal(
    <div ref={box} role="tooltip" className="tooltip pointer-events-none fixed z-[100] w-max max-w-64 rounded-control bg-text px-2 py-1 text-xs font-medium text-bg shadow-float"
      style={{ left: tip.x, top: tip.y, transform: tip.below ? undefined : 'translateY(-100%)' }}>
      {tip.label}
    </div>,
    document.body,
  )
}
