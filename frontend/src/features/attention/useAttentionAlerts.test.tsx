import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: undefined as unknown, alerts: [] as { title: string; deferrable?: boolean; tone?: string }[] }))
vi.mock('./api', () => ({ useAttention: () => ({ data: state.data }) }))
vi.mock('@/features/island/alerts', () => ({ islandAlert: (a: { title: string }) => state.alerts.push(a) }))

const { useAttentionAlerts } = await import('./useAttentionAlerts')
const signal = (key: string, level: string) => ({ key, kind: 'follow_up', level, title: key, reason: '', link: '/tasks', actions: [], params: {} })

beforeEach(() => {
  state.data = undefined
  state.alerts = []
})

describe('Needs you in the Island', () => {
  it('alerts new signals only: urgent at once, today after focus, fyi not at all', () => {
    state.data = [signal('old', 'urgent')]
    const { rerender } = renderHook(() => useAttentionAlerts())
    expect(state.alerts).toEqual([])
    state.data = [signal('old', 'urgent'), signal('new', 'urgent'), signal('later', 'today'), signal('info', 'fyi')]
    rerender()
    expect(state.alerts.map((a) => [a.title, a.tone, a.deferrable])).toEqual([['new', 'error', false], ['later', 'warning', true]])
    rerender()
    expect(state.alerts).toHaveLength(2)
  })
})
