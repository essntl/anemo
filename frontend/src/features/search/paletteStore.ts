import { create } from 'zustand'

/**
 * Whether the search box (Ctrl+K) is open, and the text it opens with. A store, so the
 * rail's Search button and the launcher's field (which hands over what was typed) can open it.
 */
interface PaletteState {
  open: boolean
  /** What the box starts with when it opens (read once, as it opens). */
  query: string
  setOpen: (open: boolean) => void
  /** Opens the box with this text already typed. */
  openWith: (query: string) => void
}

export const usePalette = create<PaletteState>((set) => ({
  open: false,
  query: '',
  setOpen: (open) => set({ open, query: '' }),
  openWith: (query) => set({ open: true, query }),
}))
