import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mutate = vi.fn()
let code: Record<string, unknown> = {}
vi.mock('@/features/settings/api', () => ({
  useSettings: () => ({ data: { code } }),
  useSaveSection: () => ({ mutate, isPending: false }),
}))
let devices: object[] = []
vi.mock('@/features/code/api', () => ({ useCodeDevices: () => ({ data: devices }) }))

const { DeviceCodeCard } = await import('./DeviceCodeCard')

// Radix Select scrolls to the chosen option, which jsdom can't do.
Element.prototype.scrollIntoView ??= () => {}

const pc = (id: string, name: string, more: object = {}) =>
  ({ id, name, online: true, last_seen_at: null, share: true, start: true, cancel: true, commands: true, options: true, ...more })

beforeEach(() => {
  mutate.mockClear()
  code = { keep_days: 30, auto_continue: false }
  devices = []
})

describe('Settings → Devices: Claude Code', () => {
  it('turns the default on with the rest of the code section', async () => {
    render(<DeviceCodeCard />)
    const toggle = screen.getByRole('switch', { name: 'Auto continue Claude Code jobs' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    expect(mutate).toHaveBeenCalledWith({ keep_days: 30, auto_continue: true })
  })

  it('keeps each computer’s defaults for new jobs (spec 45)', async () => {
    devices = [pc('d1', 'Desk PC'), pc('d2', 'Old PC', { options: false })]
    code = { keep_days: 30, auto_continue: false, defaults: { d1: { model: 'opus', effort: '', subagent_model: '' } } }
    render(<DeviceCodeCard />)
    const [desk, old] = screen.getAllByTestId('code-device-defaults')
    expect(within(desk).getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus')
    within(desk).getByRole('combobox', { name: 'Effort' }).focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('option', { name: 'Extra high' }))
    expect(mutate).toHaveBeenCalledWith({
      keep_days: 30, auto_continue: false, defaults: { d1: { model: 'opus', effort: 'xhigh', subagent_model: '' } },
    })
    // An older Anemo Desktop takes only the model.
    expect(within(old).queryByRole('combobox', { name: 'Effort' })).not.toBeInTheDocument()
    expect(old).toHaveTextContent('need Anemo Desktop 1.11.0 or later on Old PC')
  })
})
