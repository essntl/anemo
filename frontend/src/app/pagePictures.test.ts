import { describe, expect, it } from 'vitest'
import { placePictures } from './pagePictures'

describe("a page change's pictures", () => {
  it("put the old page's picture back where it was when the boxes differ (the Chats panel came)", () => {
    // Inbox (beside the rail, under its top bar) -> a chat (beside the Chats panel, no top bar).
    const { css, panels, dock } = placePictures(
      { page: { x: 72, y: 56 }, panel: null, dock: false },
      { page: { x: 352, y: 0 }, panel: { x: 364, y: 12 }, dock: false },
    )
    expect(css).toBe('::view-transition-old(page) { translate: -280px 56px; }\n')
    expect(panels).toBe('in')
    expect(dock).toBeNull()
  })

  it('leave it where it is when the boxes match; both chats have the panel', () => {
    const chat = { page: { x: 352, y: 0 }, panel: { x: 364, y: 12 }, dock: false }
    const { css, panels } = placePictures(chat, chat)
    expect(css).toBe('')
    expect(panels).toBe('2')
  })

  it("say when the phone's tab bar leaves (a chat opens) or comes back", () => {
    const list = { page: { x: 0, y: 48 }, panel: null, dock: true }
    const chat = { page: { x: 0, y: 0 }, panel: { x: 0, y: 0 }, dock: false }
    expect(placePictures(list, chat).dock).toBe('out')
    expect(placePictures(chat, list).dock).toBe('in')
    expect(placePictures(list, list).dock).toBe('2')
  })
})
