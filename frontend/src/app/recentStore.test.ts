import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { RECENT_LIMIT, useRecent, useRecordRecent } from './recentStore'

const chat = (id: string, title = `Chat ${id}`) => ({ kind: 'chat' as const, id, title, to: `/c/${id}` })

beforeEach(() => {
  localStorage.clear()
  useRecent.setState({ items: [] })
})

describe('the recent items', () => {
  it('puts the latest first, each item once, with its newest title', () => {
    const { record } = useRecent.getState()
    record(chat('a'), 1)
    record({ kind: 'document', id: 'd', title: 'Plan', to: '/documents/d' }, 2)
    record(chat('a', 'Renamed'), 3)
    expect(useRecent.getState().items.map((i) => [i.kind, i.id, i.title, i.at])).toEqual([
      ['chat', 'a', 'Renamed', 3],
      ['document', 'd', 'Plan', 2],
    ])
  })

  it('keeps a chat and a task with the same id apart', () => {
    useRecent.getState().record(chat('x'))
    useRecent.getState().record({ kind: 'task', id: 'x', title: 'Task', to: '/tasks?task=x' })
    expect(useRecent.getState().items).toHaveLength(2)
  })

  it('remembers only the last few', () => {
    for (let i = 0; i < RECENT_LIMIT + 3; i++) useRecent.getState().record(chat(String(i)), i)
    const items = useRecent.getState().items
    expect(items).toHaveLength(RECENT_LIMIT)
    expect(items[0].id).toBe(String(RECENT_LIMIT + 2))
  })

  it('forgets an item', () => {
    useRecent.getState().record(chat('a'))
    useRecent.getState().forget('chat', 'a')
    expect(useRecent.getState().items).toEqual([])
  })

  it('is kept on this device under anemo.recent', () => {
    useRecent.getState().record(chat('a'))
    expect(JSON.parse(localStorage.getItem('anemo.recent') ?? '{}').state.items[0]).toMatchObject({ kind: 'chat', id: 'a' })
  })

  it('records what a page opens once its title is known', () => {
    const { rerender } = renderHook(({ title }: { title?: string }) => useRecordRecent(title ? chat('a', title) : null), { initialProps: {} })
    expect(useRecent.getState().items).toEqual([])
    rerender({ title: 'Loaded' })
    expect(useRecent.getState().items.map((i) => i.title)).toEqual(['Loaded'])
  })
})
