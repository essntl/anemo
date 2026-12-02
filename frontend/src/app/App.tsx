import { type QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { LazyMotion, MotionConfig } from 'motion/react'
import { flushSync } from 'react-dom'
import { RouterProvider } from 'react-router'
import { TooltipHost } from '@/components/ui/TooltipHost'
import { useLocaleStore } from '@/lib/i18n'
import { router } from './router'

/** The animation features come in their own chunk, after the app shows (lib/motionFeatures.ts). */
const loadMotionFeatures = () => import('@/lib/motionFeatures').then((mod) => mod.default)

/** The app, drawn again from the top when the language changes (texts are read while rendering, see lib/i18n.tsx). */
export function App({ queryClient }: { queryClient: QueryClient }) {
  const locale = useLocaleStore((s) => s.locale)
  return (
    <QueryClientProvider client={queryClient}>
      {/* Movement follows the system's "reduce motion" setting (see lib/motion.ts). */}
      <MotionConfig reducedMotion="user">
        <LazyMotion features={loadMotionFeatures}>
          {/* flushSync: a page change starts its view transition at once and draws the new page in
              one go inside it (app/router.tsx), instead of after two passes of effects and in
              time slices while the screen is frozen. */}
          <RouterProvider key={locale} router={router} flushSync={flushSync} />
          {/* Names for icon-only buttons on hover and keyboard focus. */}
          <TooltipHost />
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  )
}
