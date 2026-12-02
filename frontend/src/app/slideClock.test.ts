import { describe, expect, it, vi } from 'vitest'
import { type Held, holdForFirstDraw } from './slideClock'

const animation = (): Held & { paused: boolean } => {
  const a = {
    currentTime: 0 as CSSNumberish | null,
    paused: false,
    pause: vi.fn(() => { a.paused = true }),
    play: vi.fn(() => { a.paused = false }),
  }
  return a
}

describe('a push waits for its first draw', () => {
  it('holds one frame in until a frame comes late (the chat being drawn), then plays on from there', () => {
    // Artem (1 Dec): frames at 0, 19, then 147 ms (the chat's first draw).
    const page = animation()
    const dock = animation()
    const hold = holdForFirstDraw([page, dock], 0)
    expect(page.paused && dock.paused).toBe(true)
    expect(Number(page.currentTime)).toBeCloseTo(16.7, 5)
    expect(hold.frame(19)).toBe(true) // still waiting
    expect(page.paused).toBe(true)
    expect(hold.frame(147)).toBe(false) // the late frame: the draw is done
    expect(page.paused || dock.paused).toBe(false)
    // From one frame in, not from where the clock had run to.
    expect(Number(dock.currentTime)).toBeCloseTo(16.7, 5)
  })

  it("doesn't wait more than a few frames when none comes late", () => {
    const a = animation()
    const hold = holdForFirstDraw([a], 0)
    expect(hold.frame(17)).toBe(true)
    expect(hold.frame(34)).toBe(true)
    expect(hold.frame(51)).toBe(false)
    expect(a.paused).toBe(false)
  })

  it('lets go at once when released (the time limit), and only once', () => {
    const a = animation()
    const hold = holdForFirstDraw([a], 0)
    hold.release()
    hold.release()
    expect(a.play).toHaveBeenCalledTimes(1)
    expect(hold.frame(500)).toBe(false)
  })
})
