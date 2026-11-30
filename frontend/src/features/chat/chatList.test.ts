import { describe, expect, it } from 'vitest'
import { isChatList } from './chatList'

describe('where a chat’s back leads through history', () => {
  it('only the chat list (with its filters) counts; Home, the Inbox or a new chat do not', () => {
    expect(isChatList('/chats')).toBe(true)
    expect(isChatList('/chats?view=archived')).toBe(true)
    expect(isChatList('/home')).toBe(false)
    expect(isChatList('/notifications')).toBe(false)
    expect(isChatList('/')).toBe(false)
    expect(isChatList('/c/abc')).toBe(false)
  })
})
