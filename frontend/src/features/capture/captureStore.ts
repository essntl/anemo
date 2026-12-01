/** Whether the capture sheet is open, and what it opens with (docs/specs/34-capture.md). */
import { create } from 'zustand'

export type CaptureKind = 'task' | 'event' | 'note'

interface CaptureState {
  open: boolean
  /** What the box starts with (shared text, a chat message, what Ctrl+K had typed). */
  text: string
  kind: CaptureKind
  /** Bumped on every open, so the sheet starts fresh each time. */
  session: number
  show: (text?: string, kind?: CaptureKind) => void
  close: () => void
}

export const useCapture = create<CaptureState>((set, get) => ({
  open: false,
  text: '',
  kind: 'task',
  session: 0,
  show: (text = '', kind = 'task') => set({ open: true, text, kind, session: get().session + 1 }),
  close: () => set({ open: false }),
}))

/** Open the capture sheet (for code outside React: actions, the share target). */
export const openCapture = (text?: string, kind?: CaptureKind) => useCapture.getState().show(text, kind)
