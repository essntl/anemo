import { describe, expect, it } from 'vitest'
import { parseCapture } from './parse'

// A Monday.
const NOW = '2026-11-30'

describe('parseCapture', () => {
  it('reads the end of the line, not words inside the title', () => {
    expect(parseCapture('Read Friday Night Lights', NOW).title).toBe('Read Friday Night Lights')
    const c = parseCapture('Call the bank fri 14:00 !high #errands', NOW)
    expect(c).toMatchObject({ title: 'Call the bank', date: '2026-12-04', time: '14:00', priority: 3, tags: ['errands'] })
    expect(c.parts.map((p) => p.kind)).toEqual(['day', 'time', 'priority', 'tag'])
  })

  it('reads days in every way they are typed', () => {
    expect(parseCapture('a today', NOW).date).toBe(NOW)
    expect(parseCapture('a tomorrow', NOW).date).toBe('2026-12-01')
    expect(parseCapture('a mon', NOW).date).toBe('2026-12-07') // the same weekday: a week on
    expect(parseCapture('a in 3 days', NOW).date).toBe('2026-12-03')
    expect(parseCapture('a in 2 weeks', NOW).date).toBe('2026-12-14')
    expect(parseCapture('a next week', NOW).date).toBe('2026-12-07')
    expect(parseCapture('a 12.12', NOW).date).toBe('2026-12-12')
    expect(parseCapture('a 1.3', NOW).date).toBe('2027-03-01') // past this year: next year
    expect(parseCapture('a 2027-01-05', NOW).date).toBe('2027-01-05')
    expect(parseCapture('pay rent by friday', NOW)).toMatchObject({ title: 'pay rent', date: '2026-12-04' })
  })

  it('reads times, lengths, repeats, projects and reminders', () => {
    expect(parseCapture('gym 7am', NOW).time).toBe('07:00')
    expect(parseCapture('gym at 2:30pm', NOW)).toMatchObject({ title: 'gym', time: '14:30' })
    expect(parseCapture('write ~1h30m', NOW).minutes).toBe(90)
    expect(parseCapture('stand-up every weekday', NOW).rrule).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR')
    expect(parseCapture('bins every monday', NOW).rrule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(parseCapture('rent every month', NOW).rrule).toBe('FREQ=MONTHLY')
    expect(parseCapture('draft chapter +thesis', NOW).project).toBe('thesis')
    expect(parseCapture('call mum tomorrow 18:00 remind 15m', NOW)).toMatchObject({ title: 'call mum', remind: 15, time: '18:00' })
  })

  it('reads Ukrainian, Russian and Norwegian', () => {
    expect(parseCapture('Подзвонити в банк завтра о 14:00', NOW)).toMatchObject({ title: 'Подзвонити в банк', date: '2026-12-01', time: '14:00' })
    expect(parseCapture('Зустріч пт', NOW).date).toBe('2026-12-04')
    expect(parseCapture('Звіт через 3 дні', NOW).date).toBe('2026-12-03')
    expect(parseCapture('Спорт кожного понеділка', NOW).rrule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(parseCapture('Позвонить маме сегодня', NOW)).toMatchObject({ title: 'Позвонить маме', date: NOW })
    expect(parseCapture('Отчёт каждый понедельник', NOW).rrule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(parseCapture('Ring legen i morgen kl 9:00', NOW)).toMatchObject({ title: 'Ring legen', date: '2026-12-01', time: '09:00' })
    expect(parseCapture('Trening hver mandag', NOW).rrule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(parseCapture('Søknad om 3 dager', NOW).date).toBe('2026-12-03')
  })

  it('leaves a part in the title when its chip was removed', () => {
    const first = parseCapture('Buy flowers fri !high', NOW)
    const day = first.parts.find((p) => p.kind === 'day')!
    const again = parseCapture('Buy flowers fri !high', NOW, new Set([day.id]))
    expect(again).toMatchObject({ title: 'Buy flowers fri', date: null, priority: 3 })
  })

  it('removing one chip preserves its neighbours and keeps the original wording', () => {
    const c = parseCapture('Send tomorrow at 2pm !high #work', NOW, new Set(['time:2pm', 'priority:!high']))
    expect(c).toMatchObject({ title: 'Send at 2pm !high', time: null, priority: 0, date: '2026-12-01', tags: ['work'] })
    expect(c.parts.map((part) => part.kind)).toEqual(['day', 'tag'])
  })

  it('never takes the whole line', () => {
    expect(parseCapture('tomorrow', NOW)).toMatchObject({ title: 'tomorrow', date: null })
  })
})
