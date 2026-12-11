import { describe, expect, it } from 'vitest'
import { readCapture } from '../capture/readCapture'

const parseQuickAdd = (text: string, now: string) => readCapture(text, [], new Set(), now).task

// A Tuesday.
const NOW = '2026-11-10'

describe('parseQuickAdd', () => {
  it('a plain title stays as typed', () => {
    expect(parseQuickAdd('Water the plants', NOW)).toMatchObject({ title: 'Water the plants', due_date: null, priority: 0, tags: [] })
  })

  it('reads a day, a priority and tags off the end', () => {
    expect(parseQuickAdd('Call the bank fri !high', NOW)).toMatchObject({ title: 'Call the bank', due_date: '2026-11-13', priority: 3, tags: [] })
    expect(parseQuickAdd('Buy stamps #errands #post tomorrow', NOW)).toMatchObject({ title: 'Buy stamps', due_date: '2026-11-11', priority: 0, tags: ['errands', 'post'] })
    expect(parseQuickAdd('Renew the domain today !low', NOW)).toMatchObject({ title: 'Renew the domain', due_date: NOW, priority: 1 })
  })

  it('a weekday means the next one, a week on when it is today', () => {
    expect(parseQuickAdd('Gym monday', NOW).due_date).toBe('2026-11-16')
    expect(parseQuickAdd('Seminar tuesday', NOW).due_date).toBe('2026-11-17')
    expect(parseQuickAdd('Plan next week', NOW)).toMatchObject({ title: 'Plan', due_date: '2026-11-17' })
  })

  it('takes the word that leads up to the day with it', () => {
    expect(parseQuickAdd('Pay rent by friday', NOW)).toMatchObject({ title: 'Pay rent', due_date: '2026-11-13' })
    expect(parseQuickAdd('Slides due thu', NOW)).toMatchObject({ title: 'Slides', due_date: '2026-11-12' })
  })

  it('leaves such words alone when they are not at the end', () => {
    expect(parseQuickAdd('Read Friday Night Lights', NOW)).toMatchObject({ title: 'Read Friday Night Lights', due_date: null })
    expect(parseQuickAdd('Ask about #budget numbers', NOW)).toMatchObject({ title: 'Ask about #budget numbers', tags: [] })
  })

  it('never empties the title, and ignores short lookalikes', () => {
    expect(parseQuickAdd('today', NOW)).toMatchObject({ title: 'today', due_date: null })
    expect(parseQuickAdd('Buy a sun', NOW)).toMatchObject({ title: 'Buy a', due_date: '2026-11-15' })
    expect(parseQuickAdd('Check the mo', NOW)).toMatchObject({ title: 'Check the mo', due_date: null })
  })

  it('leaves impossible dates and times in the title', () => {
    for (const value of ['2026-02-29', '31/04', '3:70pm']) {
      expect(parseQuickAdd('Check ' + value, NOW)).toMatchObject({ title: 'Check ' + value, due_date: null, due_time: null })
    }
  })

  it('starts repeat rules on their first matching day and honours explicit dates', () => {
    expect(parseQuickAdd('Call every monday 9am', NOW).due_date).toBe('2026-11-16')
    expect(parseQuickAdd('Walk every tuesday', NOW).due_date).toBe(NOW)
    expect(parseQuickAdd('Gym every weekday', '2026-11-14').due_date).toBe('2026-11-16')
    expect(parseQuickAdd('Cycle tomorrow every day', NOW).due_date).toBe('2026-11-11')
    expect(parseQuickAdd('Read remind 15m', NOW).due_date).toBe(NOW)
  })

  it('saves time, estimate, recurrence, project and reminder together', () => {
    const projects = [{ id: 'p', name: 'Studio' }]
    expect(readCapture('Design +stu tomorrow 2pm ~45m every day remind 10m', projects, new Set(), NOW).task)
      .toMatchObject({ title: 'Design', project_id: 'p', due_date: '2026-11-11', due_time: '14:00',
        estimate_minutes: 45, rrule: 'FREQ=DAILY', remind_minutes: 10 })
    expect(parseQuickAdd('Call 9am', NOW)).toMatchObject({ due_date: NOW, due_time: '09:00' })
  })

  it('keeps unknown and ambiguous project tokens, preferring exact matches', () => {
    const projects = [{ id: 'a', name: 'Art' }, { id: 'b', name: 'Artists' }, { id: 'c', name: 'Old', archived: true }]
    for (const token of ['+ar', '+unknown', '+old']) {
      expect(readCapture('Visit ' + token + ' #trip', projects).task)
        .toMatchObject({ title: 'Visit ' + token, project_id: null, tags: ['trip'] })
    }
    expect(readCapture('Visit +art', projects).task).toMatchObject({ title: 'Visit', project_id: 'a' })
  })
})
