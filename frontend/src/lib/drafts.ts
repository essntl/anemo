/**
 * Unsent text, per place (spec 30 §1): a chat's message box (`chat:<id>`), the new-chat
 * page (`chat:new`), Tasks' quick add (`tasks:add`)… Kept on this device, so it survives
 * leaving the place and a reload; cleared when it is sent. The newest MAX_DRAFTS are kept.
 * (A Code job's "Queue a message" box keeps its own drafts with their images,
 * features/code/queueStore.ts.)
 */
import { useCallback } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

const MAX_DRAFTS = 50

interface Drafts {
  /** Key → text, oldest first. */
  drafts: Record<string, string>
  set: (key: string, text: string) => void
}

export const useDrafts = create<Drafts>()(
  persist(
    (set) => ({
      drafts: {},
      set: (key, text) =>
        set((s) => {
          if ((s.drafts[key] ?? '') === text) return s
          const rest = Object.fromEntries(Object.entries(s.drafts).filter(([k]) => k !== key))
          if (!text.trim()) return { drafts: rest }
          const kept = Object.entries(rest).slice(-(MAX_DRAFTS - 1))
          return { drafts: { ...Object.fromEntries(kept), [key]: text } }
        }),
    }),
    { name: 'anemo.drafts', partialize: (s) => ({ drafts: s.drafts }) },
  ),
)

/** The draft kept under `key` ('' when there is none). */
export const draftOf = (key: string): string => useDrafts.getState().drafts[key] ?? ''

/** Keep `text` as the draft under `key` (empty text forgets it). */
export const saveDraft = (key: string, text: string): void => useDrafts.getState().set(key, text)

/** A text field's draft: [text, setText]; `key` null keeps nothing. */
export function useDraft(key: string | null): [string, (text: string) => void] {
  const text = useDrafts((s) => (key ? s.drafts[key] ?? '' : ''))
  const set = useCallback((next: string) => {
    if (key) saveDraft(key, next)
  }, [key])
  return [text, set]
}
