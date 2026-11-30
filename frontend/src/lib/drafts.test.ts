import { beforeEach, describe, expect, it } from 'vitest'
import { draftOf, saveDraft, useDrafts } from './drafts'

beforeEach(() => {
  localStorage.clear()
  useDrafts.setState({ drafts: {} })
})

describe('drafts (spec 30)', () => {
  it('keeps unsent text per place, on this device', () => {
    saveDraft('chat:1', 'half a thought')
    saveDraft('chat:new', 'a new question')
    expect(draftOf('chat:1')).toBe('half a thought')
    expect(draftOf('chat:2')).toBe('')
    expect(JSON.parse(localStorage.getItem('anemo.drafts')!).state.drafts).toEqual({ 'chat:1': 'half a thought', 'chat:new': 'a new question' })
  })

  it('forgets a draft that is emptied (sent)', () => {
    saveDraft('tasks:add', 'Call the bank')
    saveDraft('tasks:add', '')
    expect(useDrafts.getState().drafts).toEqual({})
    saveDraft('tasks:add', '   ')
    expect(useDrafts.getState().drafts).toEqual({})
  })

  it('keeps the newest 50', () => {
    for (let i = 0; i < 55; i++) saveDraft(`chat:${i}`, `text ${i}`)
    const keys = Object.keys(useDrafts.getState().drafts)
    expect(keys).toHaveLength(50)
    expect(keys[0]).toBe('chat:5')
    expect(keys.at(-1)).toBe('chat:54')
    // Typing in an old one makes it the newest.
    saveDraft('chat:5', 'again')
    expect(Object.keys(useDrafts.getState().drafts).at(-1)).toBe('chat:5')
  })
})
