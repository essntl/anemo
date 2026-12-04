import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * How the context panel beside the rail is shown (the Chats list; spec 28 §2).
 *  - `collapsed`: from 1024px up, where it sits beside the page, it can be hidden for
 *    more room (Ctrl+\). Remembered on this device.
 *  - `drawer`: below 1024px (a tablet upright) it is not beside the page; it slides over
 *    it as a drawer (tap the rail's place again, or Ctrl+\). Not remembered.
 */
interface SidebarState {
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
  drawer: boolean
  setDrawer: (drawer: boolean) => void
}

export const useSidebar = create<SidebarState>()(
  persist(
    (set) => ({
      collapsed: false,
      setCollapsed: (collapsed) => set({ collapsed }),
      drawer: false,
      setDrawer: (drawer) => set({ drawer }),
    }),
    { name: 'anemo-sidebar', partialize: (s) => ({ collapsed: s.collapsed }) },
  ),
)

/** Distraction-free Zen / Write Mode for Documents: collapses chrome around the editor. */
interface ZenModeState {
  active: boolean
  setActive: (active: boolean) => void
  toggle: () => void
}

export const useZenMode = create<ZenModeState>()((set) => ({
  active: false,
  setActive: (active) => set({ active }),
  toggle: () => set((s) => ({ active: !s.active })),
}))
