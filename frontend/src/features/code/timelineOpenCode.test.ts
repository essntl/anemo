import { describe, expect, it } from 'vitest'
import { buildTimeline, diffOf, pathOf, resultOf, subjectOf, type CodeEvent } from './timeline'

const ev = (seq: number, event: Record<string, unknown>, more: Partial<CodeEvent> = {}): CodeEvent => ({
  seq,
  kind: 'raw',
  event,
  trimmed: false,
  dropped: false,
  created_at: '2026-12-07T10:00:00Z',
  ...more,
})

describe('OpenCode timeline adapter', () => {
  it('renders init, reasoning, tool calls, text, and accumulated step_finish metrics', () => {
    const events: CodeEvent[] = [
      ev(1, { type: 'step_start', sessionID: 'ses_abc', part: { model: 'anemo/openai/gpt-4o', cwd: '/repo' } }),
      ev(2, { type: 'reasoning', sessionID: 'ses_abc', part: { text: 'Inspecting the package file.' } }),
      ev(3, {
        type: 'tool_use',
        sessionID: 'ses_abc',
        part: {
          callID: 'c1',
          tool: 'bash',
          state: { status: 'running', input: { command: 'npm test', description: 'Run tests' } },
        },
      }),
      ev(4, {
        type: 'tool_use',
        sessionID: 'ses_abc',
        part: {
          callID: 'c1',
          tool: 'bash',
          state: { status: 'completed', input: { command: 'npm test' }, output: 'All 12 passed' },
        },
      }),
      ev(5, {
        type: 'tool_use',
        sessionID: 'ses_abc',
        part: {
          callID: 'c2',
          tool: 'edit',
          state: {
            status: 'completed',
            input: { filePath: 'src/app.ts', oldString: 'const a = 1\n', newString: 'const a = 2\n' },
            output: 'Updated src/app.ts',
          },
        },
      }),
      ev(6, { type: 'step_finish', sessionID: 'ses_abc', part: { reason: 'tool-calls', cost: 0.01 } }),
      ev(7, { type: 'step_start', sessionID: 'ses_abc', part: {} }),
      ev(8, { type: 'text', sessionID: 'ses_abc', part: { text: 'Updated `src/app.ts` and tests pass.' } }),
      ev(9, { type: 'step_finish', sessionID: 'ses_abc', part: { reason: 'stop', cost: 0.025 } }),
    ]

    const items = buildTimeline(events)
    // Only one init item even across multiple step_start frames
    expect(items.filter((i) => i.kind === 'init')).toEqual([
      expect.objectContaining({ kind: 'init', engine: 'opencode', model: 'anemo/openai/gpt-4o', cwd: '/repo' }),
    ])
    expect(items.find((i) => i.kind === 'thinking')).toMatchObject({ kind: 'thinking', text: 'Inspecting the package file.' })

    const tools = items.filter((i) => i.kind === 'tool')
    expect(tools).toHaveLength(2)
    expect(tools[0].call.name).toBe('bash')
    expect(subjectOf(tools[0].call)).toBe('npm test')
    expect(tools[0].call.result).toMatchObject({ text: 'All 12 passed', isError: false })

    expect(tools[1].call.name).toBe('edit')
    expect(pathOf(tools[1].call)).toBe('src/app.ts')
    expect(diffOf(tools[1].call)).toMatchObject({ added: 1, removed: 1 })

    expect(items.find((i) => i.kind === 'text')).toMatchObject({ text: 'Updated `src/app.ts` and tests pass.' })
    expect(resultOf(items)).toMatchObject({
      subtype: 'success',
      isError: false,
      numTurns: 2,
      costUsd: 0.035,
      text: 'Updated `src/app.ts` and tests pass.',
    })
  })

  it('parses OpenCode apply_patch diffs, tool errors, retries, and error events', () => {
    const events: CodeEvent[] = [
      ev(1, { type: 'step_start', part: {} }),
      ev(2, {
        type: 'tool_use',
        part: {
          callID: 'p1',
          tool: 'apply_patch',
          state: {
            status: 'completed',
            input: { patchText: '@@ -1,2 +1,2 @@\n-old\n+new\n keep' },
            output: 'patched',
          },
        },
      }),
      ev(3, { type: 'retry', part: { message: 'Rate limited, retrying in 2s…' } }),
      ev(4, {
        type: 'tool_use',
        part: {
          callID: 'b1',
          tool: 'bash',
          state: { status: 'error', input: { command: 'false' }, error: 'exit 1' },
        },
      }),
      ev(5, { type: 'error', error: { name: 'APIError', data: { message: 'Upstream 503' } } }),
    ]

    const items = buildTimeline(events)
    const tools = items.filter((i) => i.kind === 'tool')
    expect(diffOf(tools[0].call)).toMatchObject({ added: 1, removed: 1 })
    expect(tools[1].call.result).toMatchObject({ isError: true, text: 'exit 1' })
    expect(items.find((i) => i.kind === 'notice')).toMatchObject({ text: 'Rate limited, retrying in 2s…' })
    expect(resultOf(items)).toMatchObject({ subtype: 'apierror', isError: true, text: 'Upstream 503' })
  })
})
