import { describe, expect, it } from 'vitest'
import { type UpcomingItem, upcomingItems, upcomingWindow } from './upcoming'

const today = '2026-11-29'
const item = (day: string, title: string, time = ''): UpcomingItem => ({ key: `${day}-${title}`, day, time, title, to: '/calendar' })

const items = [
  item('2026-11-28', 'Yesterday'),
  item('2026-11-29', 'Stand-up', '11:00'),
  item('2026-11-29', 'Water the plants'),
  item('2026-11-30', 'Dentist', '15:00'),
  item('2026-11-30', 'All day'),
  item('2026-12-06', 'Last day in'),
  item('2026-12-07', 'One too far'),
]

describe('Upcoming', () => {
  it('starts tomorrow while Today is shown (Today lists today)', () => {
    expect(upcomingWindow(today, true)).toEqual({ first: '2026-11-30', last: '2026-12-06' })
    expect(upcomingItems(items, today, true).map((i) => i.title)).toEqual(['All day', 'Dentist', 'Last day in'])
  })

  it('includes today when Today is hidden, so nothing due today drops out of sight', () => {
    expect(upcomingWindow(today, false)).toEqual({ first: '2026-11-29', last: '2026-12-06' })
    expect(upcomingItems(items, today, false).map((i) => i.title)).toEqual(['Water the plants', 'Stand-up', 'All day', 'Dentist', 'Last day in'])
  })

  it('crosses months and years', () => {
    expect(upcomingWindow('2026-12-31', true)).toEqual({ first: '2027-01-01', last: '2027-01-07' })
  })
})
