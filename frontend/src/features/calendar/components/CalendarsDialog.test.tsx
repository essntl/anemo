import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { mockApi, stubMatchMedia } from '@/test/pluginFixtures'
import { CalendarsDialog } from './CalendarsDialog'

stubMatchMedia()
let added: unknown[] = []

const SUB = {
  id: 's1', name: 'Work', host: 'cal.example.com', color: '#1f9d6b', project_id: null, busy: true, enabled: true,
  refresh_minutes: 30, fetched_at: new Date().toISOString(), next_fetch_at: null, failures: 0, last_error: null, event_count: 12,
}

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><CalendarsDialog onClose={() => {}} /></QueryClientProvider>)
}

beforeEach(() => {
  added = []
  mockApi({
    'GET /api/calendar/subscriptions': () => [SUB],
    'POST /api/calendar/subscriptions': ({ body }) => { added.push(body); return { ...SUB, id: 's2' } },
    'GET /api/calendar/feed': () => ({ active: false, url: null }),
    'POST /api/calendar/feed': () => ({ active: true, url: 'https://anemo.example/api/public/calendar/abc.ics' }),
    'GET /api/projects': () => [],
  })
})

describe('the calendars dialog', () => {
  it('lists subscriptions with where they come from and how many events they have', async () => {
    show()
    const row = await screen.findByTestId('subscription')
    expect(row.textContent).toContain('Work')
    expect(row.textContent).toContain('cal.example.com')
    expect(row.textContent).toContain('12 events')
  })

  it('subscribes to an address', async () => {
    show()
    await userEvent.type(screen.getByPlaceholderText('webcal://…'), 'webcal://school.example/timetable.ics')
    await userEvent.type(screen.getByPlaceholderText('Work'), 'School')
    await userEvent.click(screen.getByRole('button', { name: 'Subscribe' }))
    await waitFor(() => expect(added).toHaveLength(1))
    expect(added[0]).toMatchObject({ name: 'School', url: 'webcal://school.example/timetable.ics', busy: true, refresh_minutes: 30 })
  })

  it('shows the published address once, right after it was made', async () => {
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Publish my calendar' }))
    expect(await screen.findByTestId('feed-url')).toHaveValue('https://anemo.example/api/public/calendar/abc.ics')
  })
})
