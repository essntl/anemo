import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'
import { draftOf } from '@/lib/drafts'
import { mockApi, stubMatchMedia } from '@/test/pluginFixtures'
import { CaptureSheet } from './CaptureSheet'
import { openCapture, useCapture } from './captureStore'

stubMatchMedia()

let posted: { path: string; body: unknown }[] = []

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const wrap = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/home']}>
        <Routes>
          <Route path="/home" element={children} />
          <Route path="/" element={<p>new chat</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return render(<CaptureSheet />, { wrapper: wrap })
}

beforeEach(() => {
  posted = []
  useCapture.setState({ open: false })
  mockApi({
    'GET /api/projects': () => [{ id: 'p1', name: 'Thesis' }],
    'GET /api/daily-notes/today': () => ({ day: '2026-11-30', heading: 'Notes', document: null }),
    'POST /api/tasks': ({ path, body }) => { posted.push({ path, body }); return { id: 't1', ...(body as object) } },
    'POST /api/calendar/events': ({ path, body }) => { posted.push({ path, body }); return { id: 'e1', ...(body as object) } },
  })
})

describe('the capture sheet', () => {
  it('saves a task with what the line says, at Enter, and shows what it understood', async () => {
    show()
    act(() => openCapture())
    const box = await screen.findByTestId('capture-input')
    await userEvent.type(box, 'Draft chapter tomorrow 14:00 +thes !high')
    expect(screen.getByTestId('capture-chips').textContent).toContain('14:00')
    await waitFor(() => expect(screen.getByTestId('capture-chips').textContent).toContain('Thesis'))
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0].path).toBe('/api/tasks')
    expect(posted[0].body).toMatchObject({ title: 'Draft chapter', due_time: '14:00', priority: 3, project_id: 'p1' })
    expect(useCapture.getState().open).toBe(false)
  })

  it('saves an event with its length', async () => {
    show()
    act(() => openCapture('Dentist fri 9:00 ~30m', 'event'))
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
    await waitFor(() => expect(posted).toHaveLength(1))
    const body = posted[0].body as { title: string; start_at: string; end_at: string; all_day: boolean }
    expect(posted[0].path).toBe('/api/calendar/events')
    expect(body.title).toBe('Dentist')
    expect(body.all_day).toBe(false)
    expect(new Date(body.end_at).getTime() - new Date(body.start_at).getTime()).toBe(30 * 60_000)
  })

  it('keeps a part in the title when its chip is taken back', async () => {
    show()
    act(() => openCapture('Read Friday fri'))
    await userEvent.click(await screen.findByRole('button', { name: 'Keep “fri” in the title' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0].body).toMatchObject({ title: 'Read Friday fri', due_date: null })
  })

  it('hands the text to a new chat with Ctrl+Enter, without saving anything', async () => {
    show()
    act(() => openCapture('What should I plan first?'))
    await userEvent.type(await screen.findByTestId('capture-input'), '{Control>}{Enter}{/Control}')
    expect(draftOf('chat:new')).toBe('What should I plan first?')
    expect(posted).toHaveLength(0)
    expect(await screen.findByText('new chat')).toBeInTheDocument()
  })
})
