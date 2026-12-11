import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPageWarmer, warmOnIntent, warmPage } from './warmPages'

afterEach(() => setPageWarmer(() => {}))

describe('warming a page before it is opened', () => {
  it('warms the same saved place on focus, touch and hover, only after intent', () => {
    const warm = vi.fn()
    setPageWarmer(warm)
    const events = warmOnIntent('/documents/123#note')
    expect(warm).not.toHaveBeenCalled()
    events.onFocus()
    events.onPointerDown()
    events.onPointerEnter()
    expect(warm.mock.calls).toEqual([['/documents/123'], ['/documents/123'], ['/documents/123']])
  })

  it('loads the page at an address, whatever its query', () => {
    const warm = vi.fn()
    setPageWarmer(warm)
    warmPage('/tasks?view=board')
    warmPage('/calendar#today')
    expect(warm.mock.calls.map((c) => c[0])).toEqual(['/tasks', '/calendar'])
  })
})
