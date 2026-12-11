import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { QuickAdd } from './parts'

it('submits from the touch button and keeps a newer draft while saving', async () => {
  const user = userEvent.setup()
  let finish!: () => void
  const onAdd = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
  render(<QuickAdd placeholder="Add a task" onAdd={onAdd} />)
  const input = screen.getByRole('textbox')
  expect(screen.queryByRole('button')).toBeNull()
  await user.type(input, ' First ')
  await user.click(screen.getByRole('button', { name: 'Add' }))
  expect(onAdd).toHaveBeenCalledWith('First')
  await user.clear(input)
  await user.type(input, 'Next')
  await act(async () => finish())
  expect(input).toHaveValue('Next')
})

it('preserves a failed entry for retry and submits it again with Enter', async () => {
  const user = userEvent.setup()
  const onAdd = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  render(<QuickAdd placeholder="Add a note" onAdd={onAdd} />)
  const input = screen.getByRole('textbox')
  await user.type(input, 'Draft{Enter}')
  expect(await screen.findByRole('alert')).toBeVisible()
  expect(input).toHaveValue('Draft')
  await user.keyboard('{Enter}')
  expect(input).toHaveValue('')
  expect(screen.queryByRole('alert')).toBeNull()
})
