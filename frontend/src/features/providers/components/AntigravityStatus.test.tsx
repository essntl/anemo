import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { AntigravityRunnerStatus } from '../api'

let statusData: AntigravityRunnerStatus | undefined
vi.mock('../api', () => ({
  useAntigravityStatus: () => ({ data: statusData }),
}))

const { AntigravityStatus } = await import('./AntigravityStatus')

describe('AntigravityStatus', () => {
  it('shows checking message while loading', () => {
    statusData = undefined
    render(<AntigravityStatus />)
    expect(screen.getByText('Checking the agy-runner…')).toBeInTheDocument()
  })

  it('shows signed-in status, CLI version, and quota bars', () => {
    statusData = {
      state: 'signed_in',
      cli_version: '1.5.23',
      login_command: 'docker compose exec -it agy-runner agy acp --login',
      start_command: 'docker compose --profile antigravity up -d',
      quota: {
        groups: [
          {
            id: 'gemini',
            name: 'Gemini',
            buckets: [
              { id: 'gemini-5h', name: '5-hour', window: '5h', remaining_fraction: 0.75, reset_time: null },
              { id: 'gemini-weekly', name: 'Weekly', window: '7d', remaining_fraction: 0.1, reset_time: null },
            ],
          },
        ],
      },
    }
    render(<AntigravityStatus />)
    expect(screen.getByText('Signed in with a Google AI subscription')).toBeInTheDocument()
    expect(screen.getByText(/Antigravity 1\.5\.23/)).toBeInTheDocument()
    const quota = screen.getByTestId('antigravity-quota')
    expect(quota).toHaveTextContent('5-hour')
    expect(quota).toHaveTextContent('25%')
    expect(quota).toHaveTextContent('Weekly')
    expect(quota).toHaveTextContent('90%')
  })

  it('shows login command when not signed in', () => {
    statusData = {
      state: 'not_signed_in',
      cli_version: '1.5.23',
      quota: null,
      login_command: 'docker compose exec -it agy-runner agy acp --login',
      start_command: 'docker compose --profile antigravity up -d',
    }
    render(<AntigravityStatus />)
    expect(screen.getByText('Not signed in with a Google AI subscription')).toBeInTheDocument()
    expect(screen.getByText('docker compose exec -it agy-runner agy acp --login')).toBeInTheDocument()
  })

  it('shows start and login commands when not running', () => {
    statusData = {
      state: 'not_running',
      cli_version: null,
      quota: null,
      login_command: 'docker compose exec -it agy-runner agy acp --login',
      start_command: 'docker compose --profile antigravity up -d',
    }
    render(<AntigravityStatus />)
    expect(screen.getByText('The agy-runner is not running')).toBeInTheDocument()
    expect(screen.getByText('docker compose --profile antigravity up -d')).toBeInTheDocument()
    expect(screen.getByText('docker compose exec -it agy-runner agy acp --login')).toBeInTheDocument()
  })
})
