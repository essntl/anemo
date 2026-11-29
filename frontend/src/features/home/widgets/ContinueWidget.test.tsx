import { screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders, stubMatchMedia } from '@/test/pluginFixtures'
import type { Scope } from '@/app/projectStore'
import type { Conversation } from '@/features/chat/api'
import { normalizeLayout } from '../layout'
import { WidgetGrid } from '../WidgetGrid'

const chats = vi.hoisted(() => ({ list: [] as unknown[], calls: [] as unknown[][] }))
vi.mock('@/features/chat/api', () => ({
  useConversations: (...args: unknown[]) => {
    chats.calls.push(args)
    return { isSuccess: true, data: chats.list }
  },
}))
vi.mock('@/features/tasks/api', () => ({ useProjects: () => ({ data: [{ id: 'p1', name: 'Anemo', color: '#7c6cf0' }] }) }))
let scope: Scope = { kind: 'all' }
vi.mock('@/app/projectStore', () => ({ useScope: () => scope }))

const { ContinueWidget } = await import('./ContinueWidget')

const chat = (id: string, minutesAgo: number, over: Partial<Conversation> = {}) =>
  ({ id, title: `Chat ${id}`, last_message_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(), project_id: null, active_run_id: null, ...over }) as Conversation

const layout = normalizeLayout([{ id: 'continue', w: 1, h: 1 }]).map((w) => (w.id === 'continue' ? w : { ...w, hidden: true }))
const show = () =>
  renderWithProviders(
    <WidgetGrid layout={layout} editing={false} actions={{ move: vi.fn(), resize: vi.fn(), setHidden: vi.fn() }} shown={() => true}
      render={(w) => <ContinueWidget item={w} />} />,
  )

beforeEach(() => {
  chats.list = []
  chats.calls = []
  scope = { kind: 'all' }
  stubMatchMedia()
})
afterEach(() => vi.unstubAllGlobals())

describe('Continue on Home', () => {
  it('lists the three chats talked in last, with their time, and leads to all chats', () => {
    chats.list = [chat('a', 0, { project_id: 'p1' }), chat('b', 90), chat('c', 3 * 24 * 60)]
    show()
    expect(chats.calls[0]).toEqual(['', { noProject: false, limit: 3 }])
    const links = screen.getAllByRole('link').filter((a) => a.getAttribute('href')?.startsWith('/c/'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/c/a', '/c/b', '/c/c'])
    expect(links[0]).toHaveTextContent('Chat anow')
    expect(links[1]).toHaveTextContent('1h')
    expect(screen.getByRole('link', { name: 'All chats' })).toHaveAttribute('href', '/chats')
  })

  it('follows the project Home shows', () => {
    scope = { kind: 'project', project: { id: 'p1', name: 'Anemo' } as Extract<Scope, { kind: 'project' }>['project'] }
    show()
    expect(chats.calls[0]).toEqual(['', { projectId: 'p1', limit: 3 }])
  })

  it('folds to one line on a phone while there are no chats', () => {
    show()
    expect(screen.getByTestId('folded-widget')).toHaveTextContent('ContinueNo chats yet.')
  })
})
