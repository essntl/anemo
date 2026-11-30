import { describe, expect, it } from 'vitest'
import { anchorBox } from './islandAnchor'

function boxed(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
  Object.defineProperty(el, 'offsetWidth', { value: width })
  return el
}

describe('anchorBox', () => {
  it("places the Island on a chat's header row, not on the whole page column", () => {
    // A 1600 px column (the chat and, beside it, its run panel); the chat's card starts 12 px
    // in, its header row is 1000 px wide and 56 px tall, 13 px from the top.
    const column = boxed(document.createElement('div'), 300, 0, 1600, 900)
    const row = boxed(document.createElement('div'), 312, 13, 1000, 56)
    const end = boxed(document.createElement('div'), 1162, 21, 126, 40)
    end.dataset.islandEnd = ''
    row.append(end)
    const box = anchorBox(row, column)
    expect(box).toMatchObject({ top: 13, left: 12, right: 588, height: 56 })
    // Centre 812; the buttons start at 1162: 2 × (1162 − 812) − 2 × 8.
    expect(box.room).toBe(684)
  })

  it('without buttons the room reaches the end of the row', () => {
    const column = boxed(document.createElement('div'), 0, 0, 1000, 900)
    const row = boxed(document.createElement('div'), 0, 0, 1000, 56)
    expect(anchorBox(row, column).room).toBe(984)
  })
})
