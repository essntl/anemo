/**
 * The Claude Code command shown in the command panel (CommandPanel.tsx), opened from the
 * Code page's boxes, the usage popup's Refresh and the chat's /usage and /context; and
 * the "What's contributing" lines of each computer's last /usage, which the usage popup
 * shows (they come only from /usage).
 */
import { create } from 'zustand'
import type { CodeCommandName, CodeCommandResult, CodeEngine } from './api'

export interface CodeCommandRequest {
  command: CodeCommandName
  /** Which coding CLI to run the command against (default: claude). */
  engine?: CodeEngine
  /** The computer (null: the default one, or the one picked in the panel). */
  deviceId?: string | null
  /** /context of this job's session. */
  jobId?: string | null
  /** A new number each time, so running the same command again runs it again. */
  key: number
}

type Contributing = CodeCommandResult['contributing']

interface CodeCommandState {
  request: CodeCommandRequest | null
  /** The last /usage's "What's contributing" blocks, by computer id. */
  contributing: Record<string, Contributing>
  open: (request: Omit<CodeCommandRequest, 'key'>) => void
  close: () => void
  setContributing: (deviceId: string, blocks: Contributing) => void
}

let counter = 0

export const useCodeCommand = create<CodeCommandState>((set) => ({
  request: null,
  contributing: {},
  open: (request) => set({ request: { ...request, key: ++counter } }),
  close: () => set({ request: null }),
  setContributing: (deviceId, blocks) => set((s) => ({ contributing: { ...s.contributing, [deviceId]: blocks } })),
}))

/** Opens the panel with this command (from outside a component, too). */
export const openCodeCommand = (request: Omit<CodeCommandRequest, 'key'>) => useCodeCommand.getState().open(request)
