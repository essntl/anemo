import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { daysIn, rangeFor } from '@/features/usage/ranges'
import { Highlighted } from './Highlighted'
import { matchingPages } from './pages'

describe('search box pages', () => {
  it('prioritizes exact names and finds the specific settings card by its controls', () => {
    expect(matchingPages('activity')[0].to).toBe('/activity')
    expect(matchingPages('settings dark mode')[0]).toMatchObject({ to: '/settings/appearance#theme', hint: 'Dark mode' })
    expect(matchingPages('tabs phone')[0].to).toBe('/settings/pages#phone-tabs')
    expect(matchingPages('settings sidebar')[0].to).toBe('/settings/pages#rail')
    expect(matchingPages('settings all pages')[0].to).toBe('/settings/pages#all-pages')
    expect(matchingPages('start page')[0].to).toBe('/settings/general#start-page')
    expect(matchingPages('settings offline copy')[0].to).toBe('/settings/general#offline-copy')
    expect(matchingPages('device tokens')[0].to).toBe('/settings/general#device-tokens')
    expect(matchingPages('confirmation destructive')[0].to).toBe('/settings/general#confirm-actions')
    expect(matchingPages('fonts')[0].to).toBe('/settings/appearance#fonts')
    expect(matchingPages('settings pomodoro', ['music', 'focus'])).toEqual([])
  })

  it('finds pages by name or keyword, every word must match', () => {
    expect(matchingPages('cal').map((p) => p.to)).toEqual(['/calendar'])
    expect(matchingPages('todo').map((p) => p.to)).toEqual(['/tasks'])
    expect(matchingPages('settings mcp').map((p) => p.to)).toEqual(['/settings/mcp'])
    expect(matchingPages('settings zeppelin')).toEqual([])
    // No query: the main pages; the sections of Settings only once something is typed.
    expect(matchingPages('').length).toBeGreaterThan(10)
    expect(matchingPages('').some((p) => p.to.startsWith('/settings/'))).toBe(false)
    expect(matchingPages('settings').length).toBeGreaterThan(5)
  })
})

describe('search snippets', () => {
  it('highlights the words the server marked', () => {
    const { container } = render(<Highlighted text="tell me about «otters» and «seals»." />)
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['otters', 'seals'])
    expect(container.textContent).toBe('tell me about otters and seals.')
  })

  it('shows text without marks as it is', () => {
    const { container } = render(<Highlighted text="plain text" />)
    expect(container.querySelector('mark')).toBeNull()
    expect(container.textContent).toBe('plain text')
  })
})

describe('usage periods', () => {
  const now = new Date(2026, 9, 15, 14, 30) // 15 October 2026, local time

  it('starts and ends periods at local midnight', () => {
    const today = rangeFor('today', now)
    expect(new Date(today.start!)).toEqual(new Date(2026, 9, 15))
    expect(new Date(today.end!)).toEqual(new Date(2026, 9, 16))
    expect(new Date(rangeFor('7d', now).start!)).toEqual(new Date(2026, 9, 9))
    expect(new Date(rangeFor('month', now).start!)).toEqual(new Date(2026, 9, 1))
    expect(rangeFor('all', now)).toEqual({ start: null, end: null })
  })

  it('lists every day of a period for the chart', () => {
    expect(daysIn(rangeFor('7d', now))).toEqual([
      '2026-10-09', '2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15',
    ])
    expect(daysIn(rangeFor('30d', now))).toHaveLength(30)
    expect(daysIn(rangeFor('all', now))).toBeNull()
  })
})

describe('search box and pages that are turned off', () => {
  it('does not offer a page that is off, or its actions', async () => {
    const { matchingActions } = await import('./actions')
    expect(matchingPages('music').map((p) => p.to)).toContain('/music')
    expect(matchingPages('music', ['music']).map((p) => p.to)).not.toContain('/music')
    expect(matchingPages('', ['music', 'focus']).map((p) => p.to)).not.toEqual(expect.arrayContaining(['/music', '/focus', '/stats']))
    expect(matchingActions('music').length).toBeGreaterThan(0)
    expect(matchingActions('music', ['music'])).toEqual([])
    expect(matchingActions('focus', ['music']).map((a) => a.label)).toContain('Start focus')
  })

  it('keeps Settings > Focus & music until both pages are off', () => {
    expect(matchingPages('settings focus', ['music']).map((p) => p.to)).toContain('/settings/focus')
    expect(matchingPages('settings focus', ['music', 'focus']).map((p) => p.to)).not.toContain('/settings/focus')
  })
})
