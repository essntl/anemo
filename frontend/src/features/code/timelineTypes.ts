/** Shared data shapes of the Code timeline (used by timeline.ts and timelineAgy.ts). */

export type Json = Record<string, unknown>

export interface ToolResult {
  seq: number
  /** The text the model got back (text blocks joined). */
  text: string
  isError: boolean
  /** Claude Code's own details of the result (`tool_use_result`): stdout/stderr, a patch, … */
  data?: Json
  /** Image blocks in the result: never loaded, only counted. */
  images: number
  trimmed: boolean
}

export interface ToolCall {
  id: string
  name: string
  input: Json
  seq: number
  result?: ToolResult
  /** A Task/Agent call: the sub-agent's own events. */
  children: TimelineItem[]
  /** The call's event was trimmed (or only its stub was stored). */
  trimmed: boolean
}

export interface ResultInfo {
  subtype?: string
  isError: boolean
  text?: string
  numTurns?: number
  durationMs?: number
  costUsd?: number
}

interface Base {
  /** Unique within the timeline (one event can give several items). */
  key: string
  seq: number
  /** The event was trimmed (§6): something in it was cut. */
  trimmed: boolean
}

export type TimelineItem =
  | (Base & { kind: 'init'; engine?: 'claude' | 'antigravity' | 'opencode'; model?: string; cwd?: string })
  | (Base & { kind: 'system'; subtype: string })
  | (Base & { kind: 'text'; text: string })
  | (Base & { kind: 'thinking'; text: string })
  /** A user message's own text: a sub-agent's prompt, "[Request interrupted by user]". */
  | (Base & { kind: 'user'; text: string })
  /** A message sent while the job ran, taken in here (`at`: when its echo arrived). */
  | (Base & { kind: 'message'; text: string; at: string })
  // Something Claude Code itself put in as a user turn (a background command finished, a
  // local command's output): a quiet line, never the user's own message.
  | (Base & { kind: 'notice'; text: string })
  | (Base & { kind: 'tool'; call: ToolCall })
  | (Base & { kind: 'raw'; text: string })
  /** An event too large to keep, of which only its type is left (§6 step 4). */
  | (Base & { kind: 'too_large'; type: string })
  /** Events stored as stubs once the job held 5 MB: `count` of them, `seq`…`toSeq`. */
  | (Base & { kind: 'dropped'; toSeq: number; count: number })
  | (Base & { kind: 'result'; result: ResultInfo })
  /** An event of a type this page doesn't know. */
  | (Base & { kind: 'other'; type: string; event: Json })
