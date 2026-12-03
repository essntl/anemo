import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { CodeCommandResult, CodeDevice } from './api'

type Body = { command: string; device_id?: string | null; job_id?: string | null }
type Callbacks = { onSuccess?: (v: CodeCommandResult) => void }
const runs: Body[] = []
const state = vi.hoisted(() => ({ fail: null as unknown, pending: false }))
let devices: CodeDevice[] = []
let answer: (body: Body) => CodeCommandResult
vi.mock('./api', () => ({
  useCodeDevices: () => ({ data: devices }),
  useRunCodeCommand: () => ({
    isPending: state.pending,
    isError: Boolean(state.fail),
    error: state.fail,
    mutate: (body: Body, cb: Callbacks) => {
      runs.push(body)
      if (!state.fail) cb.onSuccess?.(answer(body))
    },
  }),
}))
const media = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/hooks/useMediaQuery', () => ({ DESKTOP: '(min-width: 768px)', useMediaQuery: () => media.desktop }))

const { CodeCommandPanel } = await import('./CommandPanel')
const { openCodeCommand, useCodeCommand } = await import('./commandStore')

// Radix Select scrolls to the chosen option, which jsdom can't do.
Element.prototype.scrollIntoView ??= () => {}

const pc = (id: string, name: string, more: Partial<CodeDevice> = {}): CodeDevice =>
  ({ id, name, online: true, last_seen_at: null, share: true, start: true, cancel: true, commands: true, options: true, ...more }) as CodeDevice

beforeEach(() => {
  runs.length = 0
  state.fail = null
  state.pending = false
  media.desktop = true
  devices = [pc('d1', 'Desk PC')]
  useCodeCommand.setState({ request: null, contributing: {} })
  answer = (body) => ({
    command: body.command as CodeCommandResult['command'], engine: 'claude', device_id: body.device_id ?? 'd1', device_name: body.device_id === 'd2' ? 'Laptop' : 'Desk PC',
    text: 'Current session: 25% used\nCurrent week (all models): 72% used', usage: null,
    contributing: [{ title: 'Last 24h · 798 requests', lines: ['92% Start fresh when you switch tasks'] }],
  })
})

describe('the command panel', () => {
  it('runs the command once it opens and shows what Claude Code printed, line by line', async () => {
    render(<CodeCommandPanel />)
    expect(screen.queryByTestId('code-command-panel')).not.toBeInTheDocument()
    act(() => openCodeCommand({ command: 'usage' }))
    expect(runs).toEqual([{ command: 'usage', device_id: null, job_id: null }])
    const panel = screen.getByRole('dialog', { name: '/usage' })
    expect(within(panel).getByText(/Current session: 25% used/)).toBeInTheDocument()
    expect(within(panel).getByText(/Current week \(all models\): 72% used/)).toBeInTheDocument()
    expect(within(panel).getByText('On Desk PC')).toBeInTheDocument()
    // /usage's "What's contributing" is kept for the usage popup.
    expect(useCodeCommand.getState().contributing.d1?.[0].title).toBe('Last 24h · 798 requests')
    await userEvent.click(within(panel).getByRole('button', { name: 'Run again' }))
    expect(runs).toHaveLength(2)
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    expect(useCodeCommand.getState().request).toBeNull()
  })

  it('runs /context of a job against it, with no computer to pick', () => {
    devices = [pc('d1', 'Desk PC'), pc('d2', 'Laptop')]
    render(<CodeCommandPanel />)
    act(() => openCodeCommand({ command: 'context', jobId: 'job-1' }))
    expect(runs).toEqual([{ command: 'context', device_id: null, job_id: 'job-1' }])
    expect(screen.queryByRole('combobox', { name: 'Computer' })).not.toBeInTheDocument()
  })

  it('names the computer when several can, and runs it again on another one picked', async () => {
    devices = [pc('d1', 'Desk PC'), pc('d2', 'Laptop'), pc('d3', 'Old PC', { commands: false })]
    render(<CodeCommandPanel />)
    act(() => openCodeCommand({ command: 'mcp' }))
    const picker = screen.getByRole('combobox', { name: 'Computer' })
    picker.focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Desk PC', 'Laptop'])
    await userEvent.click(screen.getByRole('option', { name: 'Laptop' }))
    expect(runs.at(-1)).toEqual({ command: 'mcp', device_id: 'd2', job_id: null })
  })

  it('says why it couldn’t run', () => {
    state.fail = new ApiError(409, 'commands_unsupported', 'Anemo Desktop on “Desk PC” can’t run Claude Code commands yet: update it to 1.11.0 or later.')
    render(<CodeCommandPanel />)
    act(() => openCodeCommand({ command: 'usage' }))
    expect(screen.getByRole('alert')).toHaveTextContent('update it to 1.11.0')
  })

  it('is a sheet on a phone', () => {
    media.desktop = false
    render(<CodeCommandPanel />)
    act(() => openCodeCommand({ command: 'usage' }))
    expect(screen.getByRole('dialog', { name: '/usage' })).toHaveTextContent('Current session: 25% used')
  })
})
