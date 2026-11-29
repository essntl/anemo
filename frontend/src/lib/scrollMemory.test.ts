import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recallScroll, rememberScroll, resetScrollMemory, scrollRestorer } from './scrollMemory'

/** A scrolling element whose heights the test sets (jsdom lays nothing out). */
function scroller(scrollHeight: number, clientHeight = 500) {
  const el = document.createElement('div')
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight })
  return {
    el,
    grow(to: number) {
      scrollHeight = to
    },
  }
}

beforeEach(() => resetScrollMemory())
afterEach(() => vi.useRealTimers())

describe('scroll memory (spec 30)', () => {
  it('keeps a position per view for this tab, and forgets the default one', () => {
    rememberScroll('chat:1', 1200)
    expect(recallScroll('chat:1')).toBe(1200)
    expect(JSON.parse(sessionStorage.getItem('anemo.scroll')!)).toEqual({ 'chat:1': 1200 })
    rememberScroll('chat:1', null)
    expect(recallScroll('chat:1')).toBeUndefined()
  })

  it('puts a view back once its content is tall enough', () => {
    rememberScroll('doc:1', 900)
    const { el, grow } = scroller(800)
    const restorer = scrollRestorer('doc:1')
    expect(restorer.restore(el)).toBe(false)
    expect(el.scrollTop).toBe(0)
    grow(1600)
    expect(restorer.restore(el)).toBe(true)
    expect(el.scrollTop).toBe(900)
    expect(restorer.pending).toBe(false)
  })

  it('gives up on content that never gets that tall, and leaves the view alone', () => {
    vi.useFakeTimers()
    rememberScroll('code:1', 5000)
    const { el } = scroller(900)
    const restorer = scrollRestorer('code:1', 2000)
    expect(restorer.restore(el)).toBe(false)
    vi.advanceTimersByTime(2500)
    expect(restorer.restore(el)).toBe(true)
    expect(el.scrollTop).toBe(0)
  })

  it('has nothing to do for a view without a kept position', () => {
    const restorer = scrollRestorer('chat:2')
    expect(restorer.pending).toBe(false)
    expect(restorer.restore(scroller(100).el)).toBe(true)
  })
})
