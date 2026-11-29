import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { CodeJob } from '@/features/code/threads'
import { normalizeLayout } from '../layout'
import { WidgetGrid } from '../WidgetGrid'

const jobs = vi.hoisted(() => ({ list: [] as unknown[], filters: [] as unknown[] }))
vi.mock('@/features/code/api', () => ({
  useCodeJobs: (filters: unknown) => {
    jobs.filters.push(filters)
    return { isSuccess: true, data: { pages: [{ jobs: jobs.list, has_more: false }] } }
  },
}))

const { RunningWidget } = await import('./RunningWidget')
const { jobProgress } = await import('../running')

const job = (id: string, over: Partial<CodeJob> = {}) =>
  ({ id, title: 'Long prompt first line', short_title: `Job ${id}`, prompt: 'Do it', state: 'running', started_at: new Date(Date.now() - 38 * 60_000).toISOString(), todos: [], ...over }) as CodeJob
const todo = (status: string) => ({ content: 'x', status })

const layout = normalizeLayout([{ id: 'running', w: 1, h: 1 }]).map((w) => (w.id === 'running' ? w : { ...w, hidden: true }))
const show = () =>
  renderWithProviders(
    <WidgetGrid layout={layout} editing={false} actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }} shown={() => true}
      render={(w) => <RunningWidget item={w} />} />,
  )

beforeEach(() => {
  jobs.list = []
  jobs.filters = []
  stubMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

describe('Running on Home', () => {
  it('asks for the running jobs only', () => {
    show()
    expect(jobs.filters[0]).toEqual({ project: null, state: 'running' })
  })

  it('lists each running job by its short title, with how long it has run and a bar', () => {
    jobs.list = [job('a', { todos: [todo('completed'), todo('in_progress'), todo('pending'), todo('completed')] as CodeJob['todos'] }), job('b')]
    show()
    const a = screen.getByRole('link', { name: /Job a/ })
    expect(a).toHaveAttribute('href', '/code/a')
    expect(a).toHaveTextContent('38m')
    // Half of its to-do list is done.
    expect(within(a).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50')
    // Without a to-do list nobody knows how far it is: a moving band, no value.
    const b = within(screen.getByRole('link', { name: /Job b/ })).getByRole('progressbar')
    expect(b).not.toHaveAttribute('aria-valuenow')
    expect(b.querySelector('.progress-sweep')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'Code' })).toHaveAttribute('href', '/code')
  })

  it('folds to one line on a phone while nothing runs', () => {
    show()
    const line = screen.getByTestId('folded-widget')
    expect(line).toHaveTextContent('RunningNothing running.')
    expect(line).toHaveAttribute('href', '/code')
  })
})

describe('jobProgress', () => {
  it('is the share of the to-do list done, or unknown without one', () => {
    expect(jobProgress({ todos: [] })).toBeNull()
    expect(jobProgress({ todos: [todo('completed'), todo('pending')] as CodeJob['todos'] })).toBe(0.5)
  })
})
