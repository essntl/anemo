import { useNavigate } from 'react-router'
import { type Navigation, PAGE_INFO, type PageId, useNavigation } from '@/features/settings/navigation'
import { SHORTCUTS, type ShortcutId } from '@/features/shortcuts/registry'
import { useKeySequences, useShortcut } from '@/hooks/useShortcut'

/** Every G-then-a-letter shortcut of the registry. */
export const GOTO_IDS = (Object.keys(SHORTCUTS) as ShortcutId[]).filter((id) => id.startsWith('goto.'))

/** Where a G shortcut leads (`goto.<page id>`, or Settings); nowhere for a page that is turned off. */
export function gotoAddress(id: ShortcutId, navigation: Navigation): string | null {
  const target = id.slice('goto.'.length)
  if (target === 'settings') return '/settings'
  if (!(target in PAGE_INFO)) return null
  return navigation.off.includes(target as PageId) ? null : PAGE_INFO[target as PageId].to
}

/** Where Ctrl+<digit> leads: the rail's place at that position (1 is the first), if there is one. */
export function pinnedAddress(digit: string, navigation: Navigation): string | null {
  const page = navigation.pinned[Number(digit) - 1]
  return page ? PAGE_INFO[page].to : null
}

/** G then a letter, and Ctrl+1…9 (spec 28 §2). Mounted once, in AppLayout. */
export function useNavigationKeys() {
  const navigate = useNavigate()
  const navigation = useNavigation()
  useKeySequences(GOTO_IDS, (id) => {
    const to = gotoAddress(id, navigation)
    if (to) void navigate(to)
  })
  useShortcut('app.pinned', (e) => {
    const to = pinnedAddress(e.key, navigation)
    if (to) void navigate(to)
  })
}
