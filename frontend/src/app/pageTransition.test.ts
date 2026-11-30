import { describe, expect, it } from 'vitest'
import { navMotion, sectionOf, staysOnPage } from './pageTransition'

describe('which navigations cross-fade the page', () => {
  it('names the page by the first part of the path', () => {
    expect(sectionOf('/code/abc')).toBe('code')
    expect(sectionOf('/settings/pages?x=1')).toBe('settings')
    expect(sectionOf('/')).toBe('')
  })

  it('another item of the same page, a tab or a filter: no page cross-fade', () => {
    expect(staysOnPage('/code/b', '/code/a')).toBe(true)
    expect(staysOnPage('/code', '/code/a')).toBe(true)
    expect(staysOnPage('/c/2', '/c/1')).toBe(true)
    expect(staysOnPage('/settings/pages', '/settings/general')).toBe(true)
    expect(staysOnPage('?tab=git', '/code/a')).toBe(true)
    expect(staysOnPage({ pathname: '/documents/x', search: '?q=1' }, '/documents/y')).toBe(true)
    expect(staysOnPage(null, '/tasks')).toBe(true)
  })

  it('another page: the page cross-fades', () => {
    expect(staysOnPage('/tasks', '/code/a')).toBe(false)
    expect(staysOnPage('/c/1', '/')).toBe(false)
    expect(staysOnPage('/', '/c/1')).toBe(false)
    expect(staysOnPage('/settings', '/documents')).toBe(false)
  })
})

describe('which way the page moves (spec 30 §3)', () => {
  it('another page cross-fades at every size', () => {
    expect(navMotion('/tasks', '/code', false)).toBe('fade')
    expect(navMotion('/tasks', '/code', true)).toBe('fade')
    expect(navMotion('/chats', '/c/1', false)).toBe('fade')
    // Another chat beside the Chats panel: the same, a page of its own.
    expect(navMotion('/c/1', '/c/2', false)).toBe('fade')
  })

  it('on a stacked screen, into an item is a push and back out a pop', () => {
    expect(navMotion('/chats', '/c/1', true)).toBe('push')
    expect(navMotion('/c/1', '/chats', true)).toBe('pop')
    expect(navMotion('/documents', '/documents/x', true)).toBe('push')
    expect(navMotion('/code/abc', '/code', true)).toBe('pop')
    expect(navMotion('/settings', '/settings/general', true)).toBe('push')
  })

  it('another item at the same depth, a filter, or a wide screen: the page stays', () => {
    expect(navMotion('/code/a', '/code/b', true)).toBe('none')
    expect(navMotion('/c/1', '/c/2', true)).toBe('none')
    expect(navMotion('/code', '/code/a', false)).toBe('none')
    expect(navMotion('/tasks', '/tasks?view=board', true)).toBe('none')
  })
})
