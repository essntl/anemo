import { describe, expect, it } from 'vitest'
import { dockSides } from './pagePictures'

describe("the phone's tab bar in a page change", () => {
  it('says when it leaves (a chat opens), comes back, or stays', () => {
    expect(dockSides(true, false)).toBe('out')
    expect(dockSides(false, true)).toBe('in')
    expect(dockSides(true, true)).toBe('2')
    expect(dockSides(false, false)).toBeNull()
  })
})
