import { AnimatePresence, m } from 'motion/react'
import type { ComponentProps, ReactNode } from 'react'
import { listItem, spring } from '@/lib/motion'

/*
 * A list whose items arrive, leave and reorder with motion (spec 30 §3), the same in every
 * list: a new item fades and rises into place; one that goes fades out while the ones below
 * it close up; one that moves glides to its new place. Only transform and opacity animate:
 * a leaving item is taken out of the flow at once (`popLayout`) and the others slide up by a
 * transform, so nothing animates its height.
 *
 *   <MotionList>
 *     {items.map((item) => <MotionItem key={item.id}>…</MotionItem>)}   (or <MotionLi> in a <ul>)
 *   </MotionList>
 *
 * The list's own element (the <ul> or <section> around it) needs `relative`: a leaving item is
 * held in place absolutely while it fades. What is there when the list first appears doesn't
 * animate (`initial={false}`); key the list by what it shows (a folder) when all of it is
 * replaced, so that change is a cross-fade of the whole list rather than every row leaving.
 * Reduced motion: <MotionConfig reducedMotion="user"> keeps the fades and drops the movement.
 */
export function MotionList({ children }: { children: ReactNode }) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {children}
    </AnimatePresence>
  )
}

const item = { layout: 'position', variants: listItem, initial: 'initial', animate: 'animate', exit: 'exit', transition: { layout: spring.smooth } } as const

/** One item of a <MotionList> (a <div>); its props go to the element. */
export function MotionItem(props: ComponentProps<typeof m.div>) {
  return <m.div {...item} {...props} />
}

/** The same as a list item (<li>), for a <ul>. */
export function MotionLi(props: ComponentProps<typeof m.li>) {
  return <m.li {...item} {...props} />
}
