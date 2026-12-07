/**
 * OpenCode CLI (`opencode run --format json`) event adapter for the Code timeline.
 * Pure: no React, no IO.
 *
 * OpenCode emits NDJSON objects with `"type": "step_start" | "reasoning" | "text" |
 * "tool_use" | "step_finish" | "error" | "retry" | "background_wait"`.
 */
import type { Json, TimelineItem, ToolCall } from './timelineTypes'

const obj = (v: unknown): Json | undefined => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

const OPENCODE_TYPES = new Set([
  'step_start',
  'step_finish',
  'tool_use',
  'text',
  'reasoning',
  'error',
  'retry',
  'background_wait',
])

export function isOpenCodeEvent(e: Json): boolean {
  return typeof e.type === 'string' && OPENCODE_TYPES.has(e.type)
}

export interface OpenCodeTimelineState {
  started: boolean
  tools: Map<string, ToolCall>
  turns: number
  costUsd: number
  hasCost: boolean
  lastText?: string
}

export function createOpenCodeState(): OpenCodeTimelineState {
  return { started: false, tools: new Map(), turns: 0, costUsd: 0, hasCost: false }
}

function asText(v: unknown): string {
  if (typeof v === 'string') return v
  if (v === null || v === undefined) return ''
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

export function applyOpenCodeEvent(
  e: Json,
  seq: number,
  trimmed: boolean,
  key: () => string,
  top: TimelineItem[],
  state: OpenCodeTimelineState,
): void {
  const type = str(e.type) ?? ''
  const part = obj(e.part) ?? {}

  if (type === 'step_start') {
    if (!state.started) {
      state.started = true
      top.push({
        kind: 'init',
        key: key(),
        seq,
        trimmed,
        engine: 'opencode',
        model: str(part.model) ?? str(e.model),
        cwd: str(part.cwd) ?? str(e.cwd),
      })
    }
    return
  }

  if (type === 'reasoning') {
    const text = str(part.text) ?? str(e.text) ?? ''
    if (text.trim()) {
      top.push({ kind: 'thinking', key: key(), seq, trimmed, text })
    }
    return
  }

  if (type === 'text') {
    const text = str(part.text) ?? str(e.text) ?? ''
    if (text.trim()) {
      state.lastText = text
      top.push({ kind: 'text', key: key(), seq, trimmed, text })
    }
    return
  }

  if (type === 'tool_use') {
    const name = str(part.tool) ?? str(part.name) ?? 'tool'
    const toolState = obj(part.state) ?? {}
    const callId = str(part.callID) ?? str(part.id) ?? `oc-${seq}`
    const input = obj(toolState.input) ?? obj(part.input) ?? {}
    let call = state.tools.get(callId)
    if (!call) {
      call = { id: callId, name, input, seq, children: [], trimmed }
      state.tools.set(callId, call)
      top.push({ kind: 'tool', key: key(), seq, trimmed, call })
    } else {
      if (Object.keys(input).length > 0) call.input = { ...call.input, ...input }
      call.trimmed ||= trimmed
    }
    const status = (str(toolState.status) ?? '').toLowerCase()
    const hasOut = toolState.output !== undefined || toolState.error !== undefined
    if (hasOut || status === 'completed' || status === 'error') {
      const isError = status === 'error' || Boolean(toolState.error)
      const text = str(toolState.error) ?? asText(toolState.output)
      call.result = { seq, text, images: 0, trimmed, isError }
    }
    return
  }

  if (type === 'step_finish') {
    state.turns += 1
    const stepCost = num(part.cost)
    if (stepCost !== undefined) {
      state.costUsd += stepCost
      state.hasCost = true
    }
    if (str(part.reason) === 'stop') {
      top.push({
        kind: 'result',
        key: key(),
        seq,
        trimmed,
        result: {
          subtype: 'success',
          isError: false,
          text: state.lastText,
          numTurns: state.turns,
          ...(state.hasCost ? { costUsd: state.costUsd } : {}),
        },
      })
    }
    return
  }

  if (type === 'error') {
    const err = obj(e.error) ?? {}
    const data = obj(err.data) ?? {}
    const name = str(err.name) ?? 'error'
    const message = str(data.message) ?? str(err.message) ?? name
    top.push({
      kind: 'result',
      key: key(),
      seq,
      trimmed,
      result: {
        subtype: name.toLowerCase(),
        isError: true,
        text: message,
        ...(state.turns > 0 ? { numTurns: state.turns } : {}),
        ...(state.hasCost ? { costUsd: state.costUsd } : {}),
      },
    })
    return
  }

  if (type === 'retry' || type === 'background_wait') {
    const message = str(part.message) ?? str(e.message)
    if (message) top.push({ kind: 'notice', key: key(), seq, trimmed, text: message })
  }
}
