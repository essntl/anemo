/**
 * Where you were in each section (spec 30 §1): the rail, the phone's tabs and the
 * launcher's tiles open a section where you left it (the last chat, document, Code job,
 * Tasks with its view and filters, the Settings section…), and its list when you are
 * already in it, like a phone's tab bar. Remembered on this device.
 */
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PAGE_INFO, type PageId } from '@/features/settings/navigation'
import { placeAt } from './placePanels'

/** The section an address is in: a page of the menus (a new chat and a conversation are Chats), or Settings. */
export function sectionOf(pathname: string): string | undefined {
  if (pathname === '/settings' || pathname.startsWith('/settings/')) return 'settings'
  return placeAt(pathname)
}

interface LastPlaces {
  /** Section → the address last shown in it (path and query). */
  places: Record<string, string>
  remember: (address: string) => void
}

export const useLastPlaces = create<LastPlaces>()(
  persist(
    (set) => ({
      places: {},
      remember: (address) => {
        // A new chat's empty page is no place to come back to: Chats reopens the last chat.
        if (address.split(/[?#]/)[0] === '/') return
        const section = sectionOf(address.split(/[?#]/)[0])
        if (section) set((s) => (s.places[section] === address ? s : { places: { ...s.places, [section]: address } }))
      },
    }),
    { name: 'anemo.lastPlaces', partialize: (s) => ({ places: s.places }) },
  ),
)

/** Notes every address the app shows (AppLayout). */
export function useRememberPlace(): void {
  const { pathname, search } = useLocation()
  useEffect(() => useLastPlaces.getState().remember(pathname + search), [pathname, search])
}

/**
 * Where a section's item leads from `pathname`: its list (`root`) while you are in the
 * section, else where you were in it last (its list the first time).
 */
export function placeHref(section: string, root: string, pathname: string, places: Record<string, string>): string {
  if (sectionOf(pathname) === section) return root
  return places[section] ?? root
}

/** A section's list page: Settings' own, else its page's address. */
function sectionRoot(section: string): string | undefined {
  if (section === 'settings') return '/settings'
  return section in PAGE_INFO ? PAGE_INFO[section as PageId].to : undefined
}

/**
 * Where going to `to` leads, by every way into a section (the rail, the phone's tabs, the
 * launcher and More, G then a letter, Ctrl+1…9, the search's "Go to"): when `to` is a section's
 * list, where you were in that section, or the list itself while you are in it (a second press;
 * so it never traps you in an item, Artem 30 Nov). Any other address is where it leads as it is.
 * One function for all of them, so they cannot drift apart again.
 */
export function placeTarget(to: string, pathname: string, places: Record<string, string>): string {
  const section = sectionOf(to.split(/[?#]/)[0])
  if (!section || sectionRoot(section) !== to) return to
  return placeHref(section, to, pathname, places)
}

/** `placeTarget` for the address shown now. */
export function usePlaceTarget(to: string): string {
  const { pathname } = useLocation()
  const places = useLastPlaces((s) => s.places)
  return placeTarget(to, pathname, places)
}
