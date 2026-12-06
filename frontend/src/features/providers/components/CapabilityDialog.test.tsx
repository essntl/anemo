import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Model } from '../api'

const mutate = vi.fn()

vi.mock('../api', () => ({
  useUpdateModel: () => ({ mutate, isPending: false, isError: false, error: null }),
}))
vi.mock('@/features/settings/api', () => ({
  useSettings: () => ({ data: { chat: { auto_compact: true, compact_at_tokens: 250_000 } } }),
}))

const { CapabilityDialog } = await import('./CapabilityDialog')

const makeModel = (overrides: Partial<Model> = {}): Model =>
  ({
    id: 'm-1',
    provider_id: 'p-1',
    provider_name: 'Local',
    provider_type: 'openai_compatible',
    model_key: 'qwen-32b',
    display_name: 'Qwen 32B',
    capabilities: { chat: true, tools: true },
    context_window: null,
    max_output: null,
    compact_at_tokens: null,
    compact_tools: false,
    pricing: null,
    provider_options: {},
    enabled: true,
    provider_enabled: true,
    ...overrides,
  }) as Model

describe('CapabilityDialog', () => {
  beforeEach(() => mutate.mockReset())
  afterEach(() => cleanup())

  it('toggles compact toolset immediately', async () => {
    const user = userEvent.setup()
    render(<CapabilityDialog model={makeModel()} onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('switch', { name: 'Compact toolset for Qwen 32B' }))
    expect(mutate).toHaveBeenCalledWith({ id: 'm-1', body: { compact_tools: true } })
  })

  it('saves context window, max output and per-model compaction point in tokens', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    mutate.mockImplementation((_args, opts?: { onSuccess?: () => void }) => opts?.onSuccess?.())

    render(<CapabilityDialog model={makeModel()} onOpenChange={onOpenChange} />)
    await user.type(screen.getByLabelText(/^Context window/), '256')
    await user.type(screen.getByLabelText(/^Max output/), '16')
    await user.type(screen.getByLabelText(/^Compact at/), '180')

    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(mutate).toHaveBeenCalledWith(
      {
        id: 'm-1',
        body: {
          context_window: 256_000,
          max_output: 16_000,
          compact_at_tokens: 180_000,
        },
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('clears a per-model compaction override back to null and rejects values below 4k', async () => {
    const user = userEvent.setup()
    render(
      <CapabilityDialog
        model={makeModel({ context_window: 128_000, compact_at_tokens: 80_000 })}
        onOpenChange={vi.fn()}
      />,
    )
    const compactInput = screen.getByLabelText(/^Compact at/)
    await user.clear(compactInput)
    await user.type(compactInput, '2')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await user.clear(compactInput)
    const saveBtn = screen.getByRole('button', { name: 'Save' })
    expect(saveBtn).toBeEnabled()
    await user.click(saveBtn)
    expect(mutate).toHaveBeenCalledWith(
      {
        id: 'm-1',
        body: {
          context_window: 128_000,
          max_output: null,
          compact_at_tokens: null,
        },
      },
      expect.any(Object),
    )
  })
})
