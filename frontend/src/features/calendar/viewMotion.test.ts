import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dateMotion, moveCalendar } from './viewMotion'

const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8')

describe('which way the calendar moves', () => {
  it('every view switch is the same cross-fade: no zoom between Month, Week and Day', () => {
    const page = read('src/features/calendar/CalendarPage.tsx')
    const css = read('src/styles/app.css')
    // One path for every view: Day ↔ Week as Week ↔ Agenda.
    expect(page).toMatch(/moveCalendar\('fade', \(\) => \{ setChosen\(next\); api\(\)\?\.changeView/)
    // Nothing scales the calendar during a switch (two time grids at slightly different
    // scales slid against each other).
    expect(css).not.toMatch(/data-calendar-motion='zoom-(in|out)'/)
    expect(css).not.toMatch(/@keyframes cal-(grow|shrink)/)
  })

  it('a later day comes from the right, an earlier one from the left, a shown one fades', () => {
    const start = new Date('2026-11-30T00:00')
    const end = new Date('2026-12-07T00:00')
    expect(dateMotion(new Date('2026-12-08T00:00'), start, end)).toBe('next')
    expect(dateMotion(new Date('2026-12-07T00:00'), start, end)).toBe('next')
    expect(dateMotion(new Date('2026-11-29T00:00'), start, end)).toBe('prev')
    expect(dateMotion(new Date('2026-12-02T00:00'), start, end)).toBe('fade')
  })
})

describe('moveCalendar: a change of view inside one view transition', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(document, 'startViewTransition')
    delete document.documentElement.dataset.calendarMotion
    delete document.documentElement.dataset.nav
  })

  it('makes the change inside the transition, marked with its kind, after the data has come', async () => {
    const order: string[] = []
    let done: Promise<void> = Promise.resolve()
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      value: (update: () => Promise<void>) => {
        order.push(`start ${document.documentElement.dataset.calendarMotion}`)
        done = update()
        return { finished: done.then(() => order.push('finished')) }
      },
    })
    document.documentElement.dataset.nav = 'push'
    moveCalendar('fade', () => order.push('change'), async () => {
      order.push('settled')
    })
    // Not a navigation: the last one's direction is dropped.
    expect(document.documentElement.dataset.nav).toBeUndefined()
    await done
    expect(order).toEqual(['start fade', 'change', 'settled', 'finished'])
    await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.documentElement.dataset.calendarMotion).toBeUndefined()
  })

  it('without view transitions the change is simply made', () => {
    const change = vi.fn()
    moveCalendar('next', change)
    expect(change).toHaveBeenCalledOnce()
    expect(document.documentElement.dataset.calendarMotion).toBeUndefined()
  })
})

/*
 * The page itself: every way of changing what the calendar shows (the view switch, ‹ ›, Today,
 * a day in the mini month) goes through moveCalendar, and the animated parts carry the names
 * the CSS gives them. A switch added without it would cut from one view to the next (as
 * #164's first version did): this fails until it goes through moveCalendar, or says why not
 * with a `motion-ok:` comment on the same line.
 */
describe('the Calendar page switches views only through the transition', () => {
  const page = read('src/features/calendar/CalendarPage.tsx')
  const css = read('src/styles/app.css')

  it('every FullCalendar move is inside moveCalendar (or explained)', () => {
    const lines = page.split('\n')
    const moves = lines.filter((line) => /\b(changeView|gotoDate)\(|\.(prev|next|today)\(\)/.test(line) && !/const changeView|onChange=\{changeView\}/.test(line))
    expect(moves.length).toBeGreaterThanOrEqual(6)
    const bare = moves.filter((line) => !line.includes('moveCalendar(') && !line.includes('motion-ok:'))
    expect(bare).toEqual([])
  })

  it('the calendar and its title are the parts the transition animates', () => {
    expect(page).toMatch(/'calendar-view [^']*'/)
    // The calendar itself is inside that element.
    expect(page).toMatch(/'calendar-view [\s\S]*?<FullCalendar\s+ref=\{calendar\}/)
    expect(page).toContain('className="calendar-title')
    expect(css).toMatch(/html\[data-calendar-motion\] \.calendar-view \{ view-transition-name: calendar; \}/)
    expect(css).toMatch(/html\[data-calendar-motion\] \.calendar-title \{ view-transition-name: calendar-title; \}/)
    for (const kind of ['next', 'prev']) {
      expect(css).toContain(`html[data-calendar-motion='${kind}']::view-transition-new(calendar)`)
    }
    // Reduced motion: still a fade.
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*data-calendar-motion\]::view-transition-new\(calendar\)[^{]*\{ animation: fade-in/)
  })
})
