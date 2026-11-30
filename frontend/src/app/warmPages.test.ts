import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPageWarmer, warmPage } from './warmPages'

afterEach(() => setPageWarmer(() => {}))

describe('warming a page before it is opened', () => {
  it('loads the page at an address, whatever its query', () => {
    const warm = vi.fn()
    setPageWarmer(warm)
    warmPage('/tasks?view=board')
    warmPage('/calendar#today')
    expect(warm.mock.calls.map((c) => c[0])).toEqual(['/tasks', '/calendar'])
  })
})
