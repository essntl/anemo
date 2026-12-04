import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '../api'
import { TaskRow } from './TaskRow'

const toggle = vi.hoisted(() => ({ fn: vi.fn<(task: unknown) => Promise<boolean>>() }))
vi.mock('../useToggleDone', () => ({ useToggleDone: () => ({ toggle: toggle.fn }) }))
vi.mock('@/features/focus/focusOnTask', () => ({ useFocusOnTask: () => () => undefined }))

const task = {
  id: 't1', title: 'Water the plants', description: '', status: 'todo', priority: 0, due_date: null, due_time: null,
  remind_minutes: null, tags: [], project_id: null, checklist: [], parent_id: null, blocked_by: [], rrule: null,
} as unknown as Task

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TaskRow task={task} projects={new Map()} info={{ all: [task], byId: new Map([[task.id, task]]) }}
          onOpen={() => undefined} notesShown={() => false} onToggleNotes={() => undefined} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.getByRole('checkbox', { name: 'Complete “Water the plants”' })
}

describe('completing a task (spec 30 §3: the check, then it leaves)', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })

  it('shows the check at once and keeps it while the task leaves the list', async () => {
    toggle.fn.mockResolvedValue(true)
    const box = show()
    await userEvent.click(box)
    expect(box).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(toggle.fn).toHaveBeenCalledWith(task))
    // Saved: the row (on its way out) still shows the check.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(box).toHaveAttribute('aria-checked', 'true')
  })

  it('takes the check back when completing was cancelled or failed', async () => {
    toggle.fn.mockResolvedValue(false)
    const box = show()
    await userEvent.click(box)
    expect(box).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(box).toHaveAttribute('aria-checked', 'false'))
  })

  it.each([false, true])('renders a single blocked badge when wide=%s', (wide) => {
    vi.stubGlobal('matchMedia', () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }))
    const blocker = { ...task, id: 'b1', title: 'Find a flat' } as Task
    const blocked = { ...task, id: 't2', title: 'Move', blocked_by: ['b1'] } as Task
    const all = [blocker, blocked]
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TaskRow task={blocked} projects={new Map()} info={{ all, byId: new Map(all.map((t) => [t.id, t])) }}
            onOpen={() => undefined} notesShown={() => false} onToggleNotes={() => undefined} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getAllByLabelText('Waits on Find a flat')).toHaveLength(1)
  })
})
