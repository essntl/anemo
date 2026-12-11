import { useCallback, useRef, useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import * as RadixDialog from '@radix-ui/react-dialog'
import { Check, MoreHorizontal } from 'lucide-react'
import { useCloseOnScroll } from '@/hooks/useCloseOnScroll'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { cn } from '@/lib/cn'
import { t } from '@/lib/i18n'

export interface MenuAction {
  label: string
  icon: ReactNode
  onSelect?: () => void
  /** Renders a download link instead of a button. */
  download?: string
  /** Renders a link that opens in a new tab (e.g. a track on YouTube). */
  href?: string
  danger?: boolean
  /** An on/off choice (e.g. Full width): the item says whether it is on (`aria-pressed`) and shows a check. */
  checked?: boolean
}

/**
 * A "⋯" button with a list of actions. Used where desktop shows actions on hover,
 * which touch screens can't do.
 *
 * From `md` up the list pops up next to the button (and scrolls if the window is too
 * low for it). On phones it is a sheet along the bottom edge instead, like the dialogs:
 * a popup next to a button low in a list had no room and ran off the screen.
 */
export function ActionMenu({ actions, label = t('More actions'), className, icon, heading, open: shown, onOpenChange }: {
  actions: MenuAction[]
  label?: string
  className?: string
  /** A small title over the list, e.g. "Start from a template". */
  heading?: string
  /** The button's icon (default "⋯"), e.g. a chevron for the menu half of a split button. */
  icon?: ReactNode
  /** Opened from outside too (a list row's right-click), with `onOpenChange`. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [own, setOwn] = useState(false)
  const open = shown ?? own
  const setOpen = useCallback((next: boolean) => {
    setOwn(next)
    onOpenChange?.(next)
  }, [onOpenChange])
  const desktop = useMediaQuery(DESKTOP)
  const contentRef = useRef<HTMLDivElement>(null)
  useCloseOnScroll(open && desktop, useCallback(() => setOpen(false), [setOpen]), contentRef)
  const trigger = (
    <button type="button" aria-label={label}
      className={cn('relative flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-muted touch-target press hover:bg-surface-hover hover:text-text', className)}>
      {icon ?? <MoreHorizontal className="h-4.5 w-4.5" />}
    </button>
  )
  const list = (
    <>
      {heading && <div className="px-3 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wider text-muted">{heading}</div>}
      <ActionList actions={actions} large={!desktop} onDone={() => setOpen(false)} />
    </>
  )

  if (!desktop) {
    return (
      <RadixDialog.Root open={open} onOpenChange={setOpen}>
        <RadixDialog.Trigger asChild>{trigger}</RadixDialog.Trigger>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fade fixed inset-0 z-50 bg-black/30" />
          <RadixDialog.Content aria-describedby={undefined}
            className="glass sheet fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-panel border border-border bg-card px-2 pt-2 shadow-float focus:outline-none pb-[max(0.5rem,env(safe-area-inset-bottom))]">
            <RadixDialog.Title className="sr-only">{label}</RadixDialog.Title>
            <div className="min-h-0 overflow-y-auto">{list}</div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    )
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={contentRef} align="end" sideOffset={4} collisionPadding={12}
          aria-label={label} inert={!open}
          onCloseAutoFocus={(event) => {
            // Radix restores focus after the exit animation. If the user already
            // opened another row's menu, refocusing this trigger dismisses it.
            const focused = document.activeElement
            if (focused && focused !== document.body && !contentRef.current?.contains(focused)) event.preventDefault()
          }}
          className="glass pop z-50 max-h-[var(--radix-popover-content-available-height)] min-w-48 overflow-y-auto rounded-card border border-border bg-card p-1.5 shadow-float">
          {list}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

function ActionList({ actions, large, onDone }: { actions: MenuAction[]; large: boolean; onDone: () => void }) {
  const item = (danger?: boolean) =>
    cn('press-row flex w-full items-center gap-3 rounded-control px-3 text-left [&>svg]:h-4 [&>svg]:w-4',
      large ? 'h-12 text-lg [&>svg]:h-5 [&>svg]:w-5' : 'h-11 text-lg',
      danger ? 'text-error' : 'text-text')
  return actions.map((a) =>
    a.download ? (
      <a key={a.label} href={a.download} download className={item(a.danger)} onClick={onDone}>
        {a.icon} {a.label}
      </a>
    ) : a.href ? (
      <a key={a.label} href={a.href} target="_blank" rel="noreferrer noopener" className={item(a.danger)} onClick={onDone}>
        {a.icon} {a.label}
      </a>
    ) : (
      <button key={a.label} type="button" className={item(a.danger)} aria-pressed={a.checked}
        onClick={() => { onDone(); a.onSelect?.() }}>
        {a.icon} {a.label}
        {a.checked && <Check className="ml-auto text-accent" />}
      </button>
    ),
  )
}
