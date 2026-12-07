import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeCache, CodeCommandResult, CodeDevice } from './api'
import type { CodeUsage } from './usage'

const runs: { command: string; device_id?: string | null }[] = []
let devices: CodeDevice[] = []
let cache: CodeCache['windows'] = []
vi.mock('./api', () => ({
  useCodeCache: () => ({ data: cache }),
  useCodeDevices: () => ({ data: devices }),
  useCodeUsage: () => ({ data: [] }),
  useRunCodeCommand: () => ({
    isPending: false,
    isError: false,
    mutate: (body: { command: string; device_id?: string | null }, cb: { onSuccess?: (v: CodeCommandResult) => void }) => {
      runs.push(body)
      cb.onSuccess?.({
        command: 'usage', engine: 'claude', device_id: 'd1', device_name: 'Desk PC', text: '', usage: null,
        contributing: [{ title: 'Last 24h · 798 requests · 3 sessions', lines: ['96% Check which models your subagents use'] }],
      })
    },
  }),
}))

const { UsageMeter } = await import('./UsageMeter')
const { useCodeCommand } = await import('./commandStore')

const usage: CodeUsage = {
  device_id: 'd1', device_name: 'Desk PC', engine: 'claude', status: 'allowed', limit_type: 'five_hour', resets_at: null, job_id: 'job-1',
  observed_at: new Date().toISOString(),
  windows: [{ name: 'five_hour', utilization: 0.25, resets_at: null, status: 'allowed' }, { name: 'seven_day', utilization: 0.72, resets_at: null, status: 'allowed' }],
}
const window = (name: '24h' | '7d', more: Partial<CodeCache['windows'][number]> = {}) => ({
  name, jobs: 3, input: 600, cache_read: 8_000, cache_creation: 1_400, requests: 4, hit_rate: 0.8, avg_context: 2_500, ...more,
})

beforeEach(() => {
  runs.length = 0
  devices = [{ id: 'd1', name: 'Desk PC', online: true, last_seen_at: null, share: true, start: true, cancel: true, commands: true, options: true, engines: ['claude'], engines_known: true, opencode_supported: false }]
  cache = [window('24h'), window('7d', { input: 400_000, cache_read: 100_000, cache_creation: 0, hit_rate: 0.2, avg_context: 50_000 })]
  useCodeCommand.setState({ request: null, contributing: {} })
})

describe('the usage popup (spec 45)', () => {
  it('shows the cache hit rates of the last day and week, warning about a low one', async () => {
    render(<UsageMeter usage={usage} />)
    await userEvent.click(screen.getByRole('button', { name: /5-hour/ }))
    const stats = screen.getByTestId('code-cache-stats')
    expect(stats).toHaveTextContent('Last 24 hours80% hits')
    expect(stats).toHaveTextContent('600 input · 8.0k cached · 1.4k written · 2.5k per request')
    expect(within(stats).getByText('20% hits')).toHaveClass('text-warning')
    expect(stats).toHaveTextContent('Few cache hits')
  })

  it('Refresh runs /usage on the computer and lists what adds to the usage', async () => {
    render(<UsageMeter usage={usage} />)
    await userEvent.click(screen.getByRole('button', { name: /5-hour/ }))
    // Focus moving into the popup keeps it open.
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(runs).toEqual([{ command: 'usage', device_id: 'd1' }])
    expect(screen.getByTestId('code-usage-contributing')).toHaveTextContent('Last 24h · 798 requests · 3 sessions96% Check which models your subagents use')
  })

  it('has no Refresh for a computer that can’t run commands', async () => {
    devices = [{ ...devices[0], commands: false }]
    render(<UsageMeter usage={usage} />)
    await userEvent.click(screen.getByRole('button', { name: /5-hour/ }))
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument()
  })
})
