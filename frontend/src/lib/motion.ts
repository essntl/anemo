/**
 * Motion in one place (spec 30 §3): the spring settings for what animates with `motion`
 * (the Dynamic Island, the home widget grid, reordering, lists, the Segmented control),
 * and the durations and easings of styles/app.css's tokens for it. Everything else uses
 * the CSS classes in styles/app.css.
 *
 * Components use `m.div` (not `motion.div`): the features are loaded lazily by
 * <LazyMotion> in app/App.tsx (lib/motionFeatures.ts), so they stay out of the first bundle.
 *
 * Reduced motion: <MotionConfig reducedMotion="user"> (main.tsx) turns movement and
 * layout animations off for people who asked their system for less motion; opacity
 * still fades, so shapes cross-fade instead of morphing.
 */
import type { Transition } from 'motion/react'

export const spring = {
  /** Small controls: a pressed button, the Segmented indicator. */
  snappy: { type: 'spring', stiffness: 520, damping: 38, mass: 0.7 },
  /** Lists and cards settling into place. */
  smooth: { type: 'spring', stiffness: 320, damping: 34, mass: 0.9 },
  /** The Island changing shape. */
  island: { type: 'spring', stiffness: 380, damping: 30, mass: 0.9 },
} satisfies Record<string, Transition>

/**
 * The motion tokens of styles/app.css (`--motion-*`, `--ease-*`), in seconds and as Bézier
 * points, for `motion` (spec 30 §3: one place for timing). Keep the two in step.
 */
export const duration = {
  fast: 0.14,
  base: 0.2,
  slow: 0.3,
  in: 0.18,
  out: 0.13,
  enter: 0.24,
  leave: 0.15,
  push: 0.28,
} as const

export const ease = {
  out: [0.16, 1, 0.3, 1],
  in: [0.4, 0, 1, 1],
  inOut: [0.65, 0, 0.35, 1],
} as const satisfies Record<string, [number, number, number, number]>

/** A short fade, used where a spring would only add movement. */
export const fade: Transition = { duration: duration.fast, ease: ease.out }

/** A list item arriving and leaving (MotionList): fades and slides in, fades out while the others close up. */
export const listItem = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0, transition: { duration: duration.in, ease: ease.out } },
  exit: { opacity: 0, transition: { duration: duration.out, ease: ease.in } },
} as const

/**
 * Cross-fade an area whose content was just swapped in place, where remounting it (a key,
 * `.swap-in`) would lose its state: a calendar changing view or week. The same fade as
 * `.swap-in`, through the Web Animations API. A fade, so it stays with reduced motion.
 */
export function crossFade(element: Element | null | undefined) {
  element?.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: duration.base * 1000, easing: `cubic-bezier(${ease.out.join(', ')})` })
}
