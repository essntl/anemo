import { describe, expect, it } from 'vitest'
import { showsChatList } from './ChatsPage'

describe('what /chats shows', () => {
  it('is the chat list below 1024px (a phone, a tablet upright)', () => {
    expect(showsChatList(false, new URLSearchParams())).toBe(true)
  })

  it('is All chats from 1024px, where the Chats panel is beside it', () => {
    expect(showsChatList(true, new URLSearchParams())).toBe(false)
  })

  it('is All chats when the address asks for it or has filters', () => {
    expect(showsChatList(false, new URLSearchParams('all=1'))).toBe(false)
    expect(showsChatList(false, new URLSearchParams('tag=work'))).toBe(false)
  })
})
