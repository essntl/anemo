/**
 * Antigravity CLI (`agy --output-format stream-json`) event adapter for the Code
 * timeline. Pure: no React, no IO.
 *
 * Antigravity emits JSON lines with `"event": "init" | "user" | "step_update" | "result"`.
 * `step_update` events carry a `step_index` and stream text deltas or tool state updates
 * in place; we merge updates for the same `step_index` into one timeline item.
 */
import type { Json, TimelineItem, ToolCall, ToolResult } from './timelineTypes'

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

const TERMINAL_TOOL_STATUS = new Set(['DONE', 'SUCCESS', 'COMPLETED', 'ERROR', 'FAILED', 'CANCELLED', 'DENIED'])
const ERROR_TOOL_STATUS = new Set(['ERROR', 'FAILED', 'DENIED'])

export interface AgyTimelineState {
  textSteps: Map<number, Extract<TimelineItem, { kind: 'text' }>>
  thinkingSteps: Map<number, Extract<TimelineItem, { kind: 'thinking' }>>
  toolSteps: Map<number, ToolCall>
}

export function createAgyState(): AgyTimelineState {
  return { textSteps: new Map(), thinkingSteps: new Map(), toolSteps: new Map() }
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

/** Handles one Antigravity stream-json event (those with a string `event` field). */
export function applyAgyEvent(
  e: Json,
  seq: number,
  trimmed: boolean,
  key: () => string,
  top: TimelineItem[],
  state: AgyTimelineState,
): void {
  const kind = str(e.event) ?? ''
  if (kind === 'init') {
    const init = obj(e.init) ?? e
    top.push({
      kind: 'init',
      key: key(),
      seq,
      trimmed,
      engine: 'antigravity',
      model: str(init.model) ?? str(e.model),
      cwd: str(init.cwd) ?? str(e.cwd),
    })
    return
  }
  if (kind === 'user') return // The prompt is already shown at the top of the job.

  if (kind === 'step_update') {
    const step = obj(e.step_update) ?? e
    const stepIdx = num(step.step_index) ?? seq
    const stepStatus = str(step.status)?.toUpperCase() ?? ''

    // 1) Agent response text / thinking deltas
    const resp = obj(step.agent_response)
    if (resp) {
      const thinkDelta = str(resp.thinking_delta) ?? str(resp.thought_delta)
      const thinkFull = str(resp.thinking) ?? str(resp.thought)
      if (thinkDelta || thinkFull) {
        const existing = state.thinkingSteps.get(stepIdx)
        if (existing) {
          existing.text = thinkDelta ? existing.text + thinkDelta : (thinkFull ?? existing.text)
          existing.trimmed ||= trimmed
        } else {
          const item: Extract<TimelineItem, { kind: 'thinking' }> = {
            kind: 'thinking',
            key: key(),
            seq,
            trimmed,
            text: thinkDelta ?? thinkFull ?? '',
          }
          state.thinkingSteps.set(stepIdx, item)
          top.push(item)
        }
      }
      const delta = str(resp.text_delta) ?? str(resp.delta)
      const full = str(resp.text) ?? str(resp.content)
      if (delta || (full && full.trim())) {
        const existing = state.textSteps.get(stepIdx)
        if (existing) {
          if (delta) existing.text += delta
          else if (full && full.length >= existing.text.length) existing.text = full
          existing.trimmed ||= trimmed
        } else {
          const item: Extract<TimelineItem, { kind: 'text' }> = {
            kind: 'text',
            key: key(),
            seq,
            trimmed,
            text: delta ?? full ?? '',
          }
          state.textSteps.set(stepIdx, item)
          top.push(item)
        }
      }
    }

    // 2) Tool invocation / update
    const tool = obj(step.tool) ?? obj(step.tool_call)
    if (tool) {
      const name = str(tool.tool_name) ?? str(tool.name) ?? 'tool'
      const params = obj(tool.parameters) ?? obj(tool.arguments) ?? obj(tool.input) ?? {}
      let call = state.toolSteps.get(stepIdx)
      if (!call) {
        call = { id: `agy-step-${stepIdx}`, name, input: params, seq, children: [], trimmed }
        state.toolSteps.set(stepIdx, call)
        top.push({ kind: 'tool', key: key(), seq, trimmed, call })
      } else {
        if (name && !call.name) call.name = name
        if (Object.keys(params).length > 0) call.input = { ...call.input, ...params }
        call.trimmed ||= trimmed
      }
      const toolStatus = str(tool.status)?.toUpperCase() ?? stepStatus
      const hasOutput = tool.output !== undefined || tool.result !== undefined || tool.response !== undefined
      const errText = str(tool.error)
      if (hasOutput || errText || TERMINAL_TOOL_STATUS.has(toolStatus)) {
        const isError = Boolean(errText) || ERROR_TOOL_STATUS.has(toolStatus)
        const text = errText ?? asText(tool.output ?? tool.result ?? tool.response)
        const result: ToolResult = { seq, text, images: 0, trimmed, isError }
        call.result = result
      }
    }

    // 3) Sub-agent step info
    const sub = obj(step.subagent_info)
    if (sub && !tool) {
      const desc = str(sub.task) ?? str(sub.description) ?? str(sub.name) ?? 'Sub-agent'
      let call = state.toolSteps.get(stepIdx)
      if (!call) {
        call = { id: `agy-sub-${stepIdx}`, name: 'Agent', input: { description: desc }, seq, children: [], trimmed }
        state.toolSteps.set(stepIdx, call)
        top.push({ kind: 'tool', key: key(), seq, trimmed, call })
      }
      const summary = str(sub.summary) ?? str(sub.output)
      const subStatus = str(sub.status)?.toUpperCase() ?? stepStatus
      if (summary || TERMINAL_TOOL_STATUS.has(subStatus)) {
        call.result = { seq, text: summary ?? '', images: 0, trimmed, isError: ERROR_TOOL_STATUS.has(subStatus) }
      }
    }
    return
  }

  if (kind === 'result') {
    const r = obj(e.result) ?? e
    const status = str(r.status)
    const upper = status?.toUpperCase() ?? ''
    const isError = r.is_error === true || (upper !== '' && upper !== 'SUCCESS' && upper !== 'OK')
    const durationSec = num(r.duration_seconds)
    const durationMs = num(r.duration_ms) ?? (durationSec !== undefined ? Math.round(durationSec * 1000) : undefined)
    top.push({
      kind: 'result',
      key: key(),
      seq,
      trimmed,
      result: {
        subtype: status?.toLowerCase(),
        isError,
        text: str(r.response) ?? str(r.error) ?? str(r.message),
        numTurns: num(r.num_turns),
        durationMs,
      },
    })
    return
  }

  top.push({ kind: 'other', key: key(), seq, trimmed, type: kind || '?', event: e })
}
