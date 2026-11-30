import { useNavigate } from 'react-router'
import { type Navigation, PAGE_INFO, type PageId, useNavigation } from '@/features/settings/navigation'
import { SHORTCUTS, type ShortcutId } from '@/features/shortcuts/registry'
import { useKeySequences, useShortcut } from '@/hooks/useShortcut'
import { placeTarget, useLastPlaces } from './lastPlaces'

/** Every G-then-a-letter shortcut of the registry. */
export const GOTO_IDS = (Object.keys(SHORTCUTS) as ShortcutId[]).filter((id) => id.startsWith('goto.'))

/** Where you are: the address shown and the last place in each section (lastPlaces.ts). */
export interface Here {
  pathname: string
  places: Record<string, string>
}

/**
 * Where a G shortcut leads (`goto.<page id>`, or Settings); nowhere for a page that is turned
 * off. With `here`, by the rail's rule (placeTarget): where you were in that section, its list
 * while you are in it.
 */
export function gotoAddress(id: ShortcutId, navigation: Navigation, here?: Here): string | null {
  const target = id.slice('goto.'.length)
  let to: string | null
  if (target === 'settings') to = '/settings'
  else if (!(target in PAGE_INFO)) to = null
  else to = navigation.off.includes(target as PageId) ? null : PAGE_INFO[target as PageId].to
  return to && here ? placeTarget(to, here.pathname, here.places) : to
}

/** Where Ctrl+<digit> leads: the rail's place at that position (1 is the first), if there is one; with `here`, as the rail does. */
export function pinnedAddress(digit: string, navigation: Navigation, here?: Here): string | null {
  const page = navigation.pinned[Number(digit) - 1]
  if (!page) return null
  return here ? placeTarget(PAGE_INFO[page].to, here.pathname, here.places) : PAGE_INFO[page].to
}

/**
 * Where you are when a key is pressed: the address the app is at, not the one last drawn. Right
 * after a change of page the two differ (the new page is drawn inside its view transition, a
 * lazy page once its code has loaded): G D then G M at once read the chat as still open, so it
 * led to the chat list instead of back to the chat.
 */
export function hereNow(): Here {
  return { pathname: window.location.pathname, places: useLastPlaces.getState().places }
}

/** G then a letter, and Ctrl+1…9 (spec 28 §2). Mounted once, in AppLayout. */
export function useNavigationKeys() {
  const navigate = useNavigate()
  const navigation = useNavigation()
  useKeySequences(GOTO_IDS, (id) => {
    const to = gotoAddress(id, navigation, hereNow())
    if (to) void navigate(to)
  })
  useShortcut('app.pinned', (e) => {
    const to = pinnedAddress(e.key, navigation, hereNow())
    if (to) void navigate(to)
  })
}
