import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SCOPE, inScope, type Scope, scopeKey, useProjectStore, useScopeChoice } from './projectStore'

const project = { kind: 'project', project: { id: 'p1' } } as Scope

beforeEach(() => {
  localStorage.clear()
  useProjectStore.setState({ page: '/tasks', scopes: {} })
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

describe('scopeKey', () => {
  it('is the page of the address; a new chat and a conversation are Chats', () => {
    expect(scopeKey('/')).toBe('chats')
    expect(scopeKey('/c/123')).toBe('chats')
    expect(scopeKey('/chats')).toBe('chats')
    expect(scopeKey('/tasks')).toBe('tasks')
    expect(scopeKey('/documents/abc')).toBe('documents')
    expect(scopeKey('/stats')).toBe('focus')
    expect(scopeKey('/views/v1')).toBe('views')
  })
})

describe('the project store', () => {
  it('starts every page at All projects', () => {
    expect(DEFAULT_SCOPE).toEqual({ projectId: null, view: 'all' })
    expect(renderHook(() => useScopeChoice()).result.current).toEqual(DEFAULT_SCOPE)
    expect(renderHook(() => useScopeChoice('documents')).result.current).toEqual(DEFAULT_SCOPE)
  })

  it('keeps one choice per page', () => {
    useProjectStore.getState().setProjectId('p1') // on Tasks, the page shown
    useProjectStore.getState().setView('uncategorized', 'documents')
    const { scopes } = useProjectStore.getState()
    expect(scopes.tasks).toEqual({ projectId: 'p1', view: 'all' })
    expect(scopes.documents).toEqual({ projectId: null, view: 'uncategorized' })
    expect(scopes.chats).toBeUndefined()
    // Another page reads its own.
    useProjectStore.getState().setPage('/c/1')
    expect(renderHook(() => useScopeChoice()).result.current).toEqual(DEFAULT_SCOPE)
    useProjectStore.getState().setPage('/tasks')
    expect(renderHook(() => useScopeChoice()).result.current).toEqual({ projectId: 'p1', view: 'all' })
  })

  it('choosing a view leaves the project; leaving a project keeps the view', () => {
    const { setProjectId, setView } = useProjectStore.getState()
    setView('uncategorized')
    setProjectId('p1')
    setProjectId(null)
    expect(useProjectStore.getState().scopes.tasks).toEqual({ projectId: null, view: 'uncategorized' })
    setProjectId('p1')
    setView('all')
    expect(useProjectStore.getState().scopes.tasks).toEqual({ projectId: null, view: 'all' })
  })

  it('remembers only the choices, not the page shown', () => {
    useProjectStore.getState().setProjectId('p1', 'chats')
    const saved = JSON.parse(localStorage.getItem('anemo-project') ?? '{}')
    expect(saved).toEqual({ state: { scopes: { chats: { projectId: 'p1', view: 'all' } } }, version: 1 })
  })

  it('starts every page at All projects after the single choice of before', async () => {
    localStorage.setItem('anemo-project', JSON.stringify({ state: { projectId: 'p1', view: 'uncategorized' }, version: 0 }))
    await useProjectStore.persist.rehydrate()
    expect(useProjectStore.getState().scopes).toEqual({})
    expect(useProjectStore.getState()).not.toHaveProperty('projectId')
  })
})
