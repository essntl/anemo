import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

type Q = { data?: unknown; isPending: boolean; isSuccess: boolean }
const ok = (data: unknown): Q => ({ data, isPending: false, isSuccess: true })
const failed: Q = { data: undefined, isPending: false, isSuccess: false }
const loading: Q = { data: undefined, isPending: true, isSuccess: false }
const sources = vi.hoisted(() => ({ automations: undefined as unknown as Q, tasks: undefined as unknown as Q, attention: { data: [] as unknown[], isPending: false } }))

vi.mock('@/app/projectStore', () => ({ useScope: () => ({ kind: 'all' }), inScope: () => true }))
vi.mock('@/features/agents/api', () => ({ usePendingApprovals: () => ok([]) }))
vi.mock('@/features/memory/api', () => ({ useMemorySummary: () => ok({ pending: 0 }) }))
vi.mock('@/features/automations/api', () => ({ useAutomations: () => sources.automations }))
vi.mock('@/features/plugins/api', () => ({ usePlugins: () => ok({ plugins: [] }) }))
vi.mock('@/features/updates/api', () => ({ useUpdates: () => ok(null) }))
vi.mock('@/features/tasks/api', () => ({ useTasks: () => sources.tasks }))
vi.mock('@/features/attention/api', () => ({ useAttention: () => sources.attention }))

const { useNeedsYou } = await import('./useNeedsYou')

const overdue = [1, 2, 3].map((n) => ({ id: `t${n}`, title: `Late ${n}`, due_date: '2020-01-0' + n, status: 'todo', project_id: null }))

describe('Needs you (spec 30 §3)', () => {
  it('shows what it found when another source fails, instead of hiding everything', () => {
    sources.automations = failed // e.g. the automation list answers 500
    sources.tasks = ok(overdue)
    const { result } = renderHook(() => useNeedsYou())
    expect(result.current.ready).toBe(true)
    expect(result.current.rows.map((r) => r.key)).toEqual(['overdue'])
    expect(result.current.rows[0].count).toBe(3)
  })

  it('waits while a source is still loading', () => {
    sources.automations = loading
    sources.tasks = ok(overdue)
    expect(renderHook(() => useNeedsYou()).result.current.ready).toBe(false)
  })

  it('puts urgent signals first, those of today after the decisions, the others last', () => {
    sources.automations = ok([{ id: 'a1', name: 'Digest', script_pending: false, last_status: 'failed' }])
    sources.tasks = ok(overdue)
    const signal = (key: string, level: string, kind = 'risk') => ({ key, kind, level, title: key, reason: '', link: '/tasks', actions: ['open'], params: { left: 60, free: 30, due: '2026-12-03' } })
    sources.attention = { isPending: false, data: [signal('late', 'urgent'), signal('chase', 'today', 'follow_up'), signal('pc', 'fyi', 'offline')] }
    const rows = renderHook(() => useNeedsYou()).result.current.rows
    expect(rows.map((r) => r.key)).toEqual(['sig-late', 'sig-chase', 'f-a1', 'overdue', 'sig-pc'])
    expect(rows[0].detail).toMatch(/^1h left, 30m free before /)
    sources.attention = { data: [], isPending: false }
  })
})
