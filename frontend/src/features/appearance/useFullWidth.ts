import { createElement } from 'react'
import { ChevronsLeftRight } from 'lucide-react'
import type { MenuAction } from '@/components/ui/ActionMenu'
import { DESKTOP, useMediaQuery } from '@/hooks/useMediaQuery'
import { t } from '@/lib/i18n'
import { useThemeStore } from '@/features/settings/theme'
import { isFullWidth, type WidthPage, withPageChoice } from './fullWidthPages'

/** Whether this page uses the full width here (never on a phone). */
export function useFullWidth(page: WidthPage): boolean {
  const desktop = useMediaQuery(DESKTOP)
  const setting = useThemeStore((s) => s.full_width)
  const pages = useThemeStore((s) => s.full_width_pages)
  return desktop && isFullWidth(page, setting, pages)
}

/**
 * The same switch as an item of the page's "⋯" menu (<PageHeader menu>): null on a phone,
 * which always keeps its layout.
 */
export function useFullWidthAction(page: WidthPage): MenuAction | null {
  const desktop = useMediaQuery(DESKTOP)
  const setting = useThemeStore((s) => s.full_width)
  const pages = useThemeStore((s) => s.full_width_pages)
  const set = useThemeStore((s) => s.set)
  if (!desktop) return null
  const on = isFullWidth(page, setting, pages)
  return {
    label: t('Full width'),
    icon: createElement(ChevronsLeftRight),
    checked: on,
    onSelect: () => set({ full_width_pages: withPageChoice(pages, page, !on, setting) }),
  }
}
