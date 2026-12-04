import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodeDevice } from './api'

let devices: CodeDevice[] = []
vi.mock('./api', () => ({
  useCodeDevices: () => ({ data: devices }),
}))

const { CodeSetupDialog } = await import('./CodeSetupDialog')

describe('CodeSetupDialog', () => {
  beforeEach(() => {
    devices = [
      {
        id: 'd1', name: 'Desk PC', online: true, last_seen_at: null,
        share: true, start: true, cancel: true, commands: true, options: true,
        engines: ['claude', 'antigravity'], engines_known: true,
      },
      {
        id: 'd2', name: 'Laptop', online: true, last_seen_at: null,
        share: true, start: true, cancel: true, commands: true, options: true,
        engines: ['claude'], engines_known: true,
      },
    ]
  })

  it('shows both engines with detected computers and calls onChoose', async () => {
    const onChoose = vi.fn()
    const onDismiss = vi.fn()
    render(<CodeSetupDialog open onChoose={onChoose} onDismiss={onDismiss} />)

    const claude = screen.getByTestId('setup-card-claude')
    expect(claude).toHaveTextContent('Ready on Desk PC, Laptop')
    const agy = screen.getByTestId('setup-card-antigravity')
    expect(agy).toHaveTextContent('Ready on Desk PC')
    expect(agy).toHaveTextContent('irm https://antigravity.google/cli/install.ps1 | iex')
    expect(agy).toHaveTextContent('curl -fsSL https://antigravity.google/cli/install.sh | bash')

    await userEvent.click(within(agy).getByRole('button', { name: 'Use Antigravity' }))
    expect(onChoose).toHaveBeenCalledWith('antigravity')

    await userEvent.click(within(claude).getByRole('button', { name: 'Use Claude Code' }))
    expect(onChoose).toHaveBeenCalledWith('claude')

    await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })
})
