import { describe, expect, it } from 'vitest'
import { isSubscribed, showsSource } from './subscribed'

describe('subscribed calendar events', () => {
  it('show no source badge: their colour says where they come from', () => {
    const subscribed = { source: 'calendar-sub', external_key: 'sub:1:uid' }
    expect(isSubscribed(subscribed)).toBe(true)
    expect(showsSource(subscribed)).toBe(false)
  })

  it('other synced events keep their badge, local ones have none', () => {
    expect(showsSource({ source: 'Google Calendar', external_key: 'g:1' })).toBe(true)
    expect(showsSource({ source: null, external_key: null })).toBe(false)
  })
})
