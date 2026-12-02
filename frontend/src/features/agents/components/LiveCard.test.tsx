import { fireEvent, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test/pluginFixtures'
import type { ToolCallView } from '../api'

const state = vi.hoisted(() => ({ tasks: [] as unknown[], toggled: [] as unknown[], undone: [] as unknown[] }))
vi.mock('@/features/tasks/api', () => ({ useTasks: () => ({ data: state.tasks, isSuccess: true }) }))
vi.mock('@/features/tasks/useToggleDone', () => ({ useToggleDone: () => ({ toggle: (t: unknown) => state.toggled.push(t) }) }))
vi.mock('@/features/activity/api', () => ({
  useUndoRunChange: () => ({ isPending: false, isSuccess: false, mutate: (v: unknown) => state.undone.push(v) }),
}))

const { LiveCard, liveTarget } = await import('./LiveCard')

const call = (tool: string, data: unknown, over: Partial<ToolCallView> = {}) =>
  ({ id: 'c1', tool_name: tool, status: 'succeeded', is_error: false, result_data: data, args: {}, ...over }) as unknown as ToolCallView

beforeEach(() => {
  state.tasks = [{ id: 't1', title: 'Call the bank (renamed)', status: 'todo', due_date: '2026-12-04', due_time: '14:00:00' }]
  state.toggled = []
  state.undone = []
})

describe('live cards', () => {
  it('knows what a call made, and that failed or unknown calls have none', () => {
    expect(liveTarget(call('create_task', { task: { id: 't1', title: 'x' } }))?.kind).toBe('task')
    expect(liveTarget(call('create_event', { event: { id: 'e1', title: 'x' } }))?.kind).toBe('event')
    expect(liveTarget(call('write_document', { path: 'documents/notes/a.md', op: 'create' }))).toEqual({ kind: 'document', path: 'documents/notes/a.md' })
    expect(liveTarget(call('update_tasks', { items: [{ id: 't1', ok: true }] }))?.kind).toBe('items')
    expect(liveTarget(call('create_task', { task: { id: 't1' } }, { is_error: true }))).toBeNull()
    expect(liveTarget(call('read_document', { path: 'documents/a.md', chars: 9 }))).toBeNull()
  })

  it('a task as it is now: tick it done, undo the change', () => {
    const target = liveTarget(call('create_task', { task: { id: 't1', title: 'Call the bank' } }))!
    renderWithProviders(<LiveCard runId="r1" target={target} />)
    expect(screen.getByRole('link', { name: 'Call the bank (renamed)' })).toHaveAttribute('href', '/tasks?task=t1')
    expect(screen.getByText(/14:00/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
    expect(state.toggled).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(state.undone).toEqual([{ runId: 'r1', objectType: 'task', objectId: 't1' }])
  })

  it('a bulk change lists each item and what failed', () => {
    const target = liveTarget(call('update_tasks', { items: [{ id: 't1', ok: true, title: 'One' }, { id: 't2', ok: false, title: 'Two', error: 'No such task' }] }))!
    renderWithProviders(<LiveCard runId="r1" target={target} />)
    expect(screen.getByRole('link', { name: 'One' })).toBeInTheDocument()
    expect(screen.getByText('No such task')).toBeInTheDocument()
  })
})
