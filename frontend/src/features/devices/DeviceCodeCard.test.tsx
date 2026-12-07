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
let openCodeModels: object | undefined
vi.mock('@/features/code/api', () => ({
  useCodeDevices: () => ({ data: devices }),
  useOpenCodeModels: () => ({ data: openCodeModels, isFetching: false }),
}))

const { DeviceCodeCard } = await import('./DeviceCodeCard')

// Radix Select scrolls to the chosen option, which jsdom can't do.
Element.prototype.scrollIntoView ??= () => {}

const pc = (id: string, name: string, more: object = {}) =>
  ({ id, name, online: true, last_seen_at: null, share: true, start: true, cancel: true, commands: true, options: true, ...more })

beforeEach(() => {
  mutate.mockClear()
  code = { keep_days: 30, auto_continue: false }
  devices = []
  openCodeModels = undefined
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

  it('offers OpenCode as default coding engine and saves per-computer OpenCode defaults', async () => {
    devices = [pc('d1', 'Desk PC', { engines: ['claude', 'opencode'], engines_known: true, opencode_supported: true })]
    openCodeModels = {
      anemo_models: [{ id: 'anemo/openai/gpt-4o', label: 'GPT-4o', provider: 'OpenAI', source: 'anemo', local: false }],
      device_models: [],
      device_error: null,
    }
    code = { keep_days: 30, auto_continue: false, engine: 'claude' }
    render(<DeviceCodeCard />)

    const engineSelect = screen.getByRole('combobox', { name: 'Default coding engine' })
    engineSelect.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('option', { name: 'OpenCode' }))
    expect(mutate).toHaveBeenCalledWith({ keep_days: 30, auto_continue: false, engine: 'opencode' })

    const oc = screen.getByTestId('code-device-opencode-defaults')
    expect(within(oc).queryByRole('combobox', { name: 'Sub-agents’ model' })).not.toBeInTheDocument()
    within(oc).getByRole('combobox', { name: 'Model' }).focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(await screen.findByRole('option', { name: 'GPT-4o · OpenAI' }))
    expect(mutate).toHaveBeenLastCalledWith({
      keep_days: 30,
      auto_continue: false,
      engine: 'claude',
      opencode_defaults: { d1: { model: 'anemo/openai/gpt-4o', effort: '', subagent_model: '' } },
    })
  })
})
