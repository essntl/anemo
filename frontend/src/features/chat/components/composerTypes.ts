/**
 * The message box's types and layout (Composer.tsx): what a page can ask of it, its
 * props, the controls under the text, and how wide it is.
 */
import { type ReactNode, type Ref, type RefObject, useLayoutEffect, useState } from 'react'
import type { CommandHost, CommandOption, CommandSpec } from '../commands'
import type { Skill } from '@/features/profiles/api'
import type { UploadedAttachment } from '../useAttachments'

/** What a page can ask the message box to do. */
export interface ComposerHandle {
  /** Answer with this skill, keeping what is typed. */
  useSkill: (skill: Skill) => void
}

export interface ComposerProps {
  handle?: Ref<ComposerHandle>
  /**
   * `referenceIds`: other chats to give the model as context for this message.
   * `skillId`: the skill chosen with / to answer it with.
   * The box is cleared at once; when the returned promise rejects (the send failed), the
   * message, its files, chats and skill are put back so nothing is lost.
   */
  onSend: (text: string, attachmentIds: string[], referenceIds: string[], skillId: string | null) => void | Promise<unknown>
  onStop?: () => void
  running: boolean
  disabled?: boolean
  /** Whether a message may be just files, with no text (not for an answer to the agent). Default true. */
  filesOnly?: boolean
  placeholder?: string
  /** Text the box starts with (e.g. a question about a document). */
  initialText?: string
  /**
   * Where unsent text is kept on this device (lib/drafts.ts), e.g. `chat:<id>`: the box
   * starts with it (unless `initialText` is given) and keeps it as it is typed, so leaving
   * the chat or reloading loses nothing. Sending clears it.
   */
  draftKey?: string
  /** Attachments the box starts with (e.g. a sketch's image). */
  initialAttachments?: UploadedAttachment[]
  /** The controls under the text box: the mode switch, the model and the like. */
  controls?: ComposerControls
  /** The chat this composer belongs to: it cannot reference itself. */
  conversationId?: string
  /** Offer skills with / (not when the message answers an agent's question). Default true. */
  skills?: boolean
  /** A skill was chosen (e.g. to switch to Agent mode for one that needs tools). */
  onSkillChange?: (skill: Skill | null) => void
  /** Take the focus when shown (not on touch screens). Default true; off for a chat beside something you type in. */
  autoFocus?: boolean
  /** Built-in slash commands (/model, /rename, …), offered before the skills (features/chat/commands.ts). */
  commands?: CommandHost
}

/** One line of the / menu: a command, a choice for one, a command to run with what was typed, or a skill. */
export type MenuEntry =
  | { kind: 'command'; spec: CommandSpec }
  | { kind: 'option'; spec: CommandSpec; option: CommandOption }
  | { kind: 'run'; spec: CommandSpec; arg: string }
  | { kind: 'skill'; skill: Skill & { command?: string } }

/** One control under the text box: a model picker, the reasoning level, a profile. */
export interface ComposerControl {
  key: string
  node: ReactNode
  /** It belongs to the agent: it comes first, next to the mode switch. */
  agent?: boolean
}

export interface ComposerControls {
  /** Chat or Agent: always in the row. */
  mode?: ReactNode
  /** The rest, in the row of a wide box. */
  options?: ComposerControl[]
  /**
   * The same on a narrow box (a phone), where they don't fit the row: a sheet that one
   * button in the row opens. The box says when it is open.
   */
  sheet?: (state: { open: boolean; onOpenChange: (open: boolean) => void }) => ReactNode
  /** What that button says: the model's name. */
  summary?: string
  /** Said after it, quieter, where there is room: the reasoning level. */
  detail?: string
}

/** Below this width (px) of the box itself, the options are in a sheet. */
export const NARROW = 640
/** From this width the sheet's button has room for its detail too. */
export const ROOMY = 440
/** Below this one it has no room for words at all: it is an icon. */
export const TIGHT = 340

/** The width of an element, or null where it can't be measured (not laid out yet). */
export function useWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  // Before the first paint, so a phone never shows the wide row for a moment.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(el.getBoundingClientRect().width || null))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return width
}
