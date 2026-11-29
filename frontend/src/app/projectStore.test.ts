import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SCOPE, inScope, type Scope, SCOPE_STORAGE_KEY, useProjectStore, useScopeChoice } from './projectStore'

const project = { kind: 'project', project: { id: 'p1' } } as Scope

beforeEach(() => {
  localStorage.clear()
  useProjectStore.setState({ scope: DEFAULT_SCOPE })
})

describe('inScope', () => {
  it('Uncategorized holds only what is in no project', () => {
    const scope: Scope = { kind: 'uncategorized' }
    expect(inScope(scope, null)).toBe(true)
    expect(inScope(scope, undefined)).toBe(true)
    expect(inScope(scope, 'p1')).toBe(false)
  })

  it('a project holds only its own', () => {
    expect(inScope(project, 'p1')).toBe(true)
    expect(inScope(project, 'p2')).toBe(false)
    expect(inScope(project, null)).toBe(false)
  })

  it('All holds everything', () => {
    const scope: Scope = { kind: 'all' }
    expect(inScope(scope, null)).toBe(true)
    expect(inScope(scope, 'p1')).toBe(true)
  })
})

describe('the project store (spec 30: one choice for every page)', () => {
  it('starts at All projects', () => {
    expect(DEFAULT_SCOPE).toEqual({ projectId: null, view: 'all' })
    expect(renderHook(() => useScopeChoice()).result.current).toEqual(DEFAULT_SCOPE)
  })

  it('is the same choice on every page, whichever page sets it', () => {
    act(() => useProjectStore.getState().setProjectId('p1', 'tasks'))
    for (const page of [undefined, 'tasks', 'documents', 'chats', 'code']) {
      expect(renderHook(() => useScopeChoice(page)).result.current).toEqual({ projectId: 'p1', view: 'all' })
    }
    act(() => useProjectStore.getState().setView('uncategorized', 'documents'))
    expect(renderHook(() => useScopeChoice('chats')).result.current).toEqual({ projectId: null, view: 'uncategorized' })
  })

  it('is kept in this browser under its old key', () => {
    act(() => useProjectStore.getState().setProjectId('p2'))
    expect(JSON.parse(localStorage.getItem(SCOPE_STORAGE_KEY)!)).toEqual({ state: { scope: { projectId: 'p2', view: 'all' } }, version: 2 })
  })

  it('starts at All projects again after the per-page choices of before (version 1)', async () => {
    localStorage.setItem(SCOPE_STORAGE_KEY, JSON.stringify({ state: { scopes: { tasks: { projectId: 'p1', view: 'all' } } }, version: 1 }))
    await act(() => useProjectStore.persist.rehydrate())
    expect(useProjectStore.getState().scope).toEqual(DEFAULT_SCOPE)
  })

  it('follows a change made in another tab', async () => {
    localStorage.setItem(SCOPE_STORAGE_KEY, JSON.stringify({ state: { scope: { projectId: 'p3', view: 'all' } }, version: 2 }))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: SCOPE_STORAGE_KEY }))
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(useProjectStore.getState().scope).toEqual({ projectId: 'p3', view: 'all' })
  })
})
