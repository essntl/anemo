import { describe, expect, it } from 'vitest'
import type { PlanItem } from './api'
import { islandPlan, nowIn, nowLineAt } from './timeline'

const item = (title: string, start: string | null, end: string | null, done = false): PlanItem => ({
  task_id: title, title, status: done ? 'done' : 'todo', done, start, end, project_id: null, focus_minutes: 0, created_for_plan: false,
})

const plan = [
  item('Report', '09:00', '10:30'),
  item('Call', '11:00', null),
  item('Plants', null, null),
  item('Gym', '18:00', '19:00'),
]

describe('nowIn', () => {
  it('is the task going on, with how far it is', () => {
    const now = nowIn(plan, 9 * 60 + 45)
    expect(now).toMatchObject({ kind: 'current', until: '10:30' })
    expect(now?.kind === 'current' && now.progress).toBeCloseTo(0.5)
  })
  it('is the next one between tasks, and a task without an end lasts half an hour', () => {
    expect(nowIn(plan, 10 * 60 + 40)).toMatchObject({ kind: 'next', at: '11:00', item: { title: 'Call' } })
    expect(nowIn(plan, 11 * 60 + 29)).toMatchObject({ kind: 'current', until: '11:30' })
    expect(nowIn(plan, 11 * 60 + 30)).toMatchObject({ kind: 'next', item: { title: 'Gym' } })
  })
  it('skips finished tasks and is empty after the last', () => {
    const done = [item('Report', '09:00', '10:30', true), plan[1]]
    expect(nowIn(done, 9 * 60 + 10)).toMatchObject({ kind: 'next', item: { title: 'Call' } })
    expect(nowIn(plan, 20 * 60)).toBeNull()
  })
})

describe('islandPlan: the Island shows Next only at the reminder', () => {
  const at = (minutes: number, items = plan) => islandPlan(nowIn(items, minutes), minutes, 5)
  it('shows nothing before the reminder', () => {
    expect(at(10 * 60 + 40)).toBeNull() // Call at 11:00 is 20 minutes away
    expect(at(10 * 60 + 54)).toBeNull()
  })
  it('shows Next from the reminder until the task starts', () => {
    expect(at(10 * 60 + 55)).toMatchObject({ kind: 'next', at: '11:00', item: { title: 'Call' } })
    expect(at(10 * 60 + 59)).toMatchObject({ kind: 'next', item: { title: 'Call' } })
  })
  it('shows nothing once the task has started (its start is a short alert of its own)', () => {
    expect(nowIn(plan, 11 * 60)).toMatchObject({ kind: 'current' })
    expect(at(11 * 60)).toBeNull()
    expect(at(9 * 60 + 45)).toBeNull()
  })
  it("uses the task's own reminder when it has one", () => {
    const own = [{ ...item('Call', '11:00', null), remind_minutes: 30 }]
    expect(at(10 * 60 + 35, own)).toMatchObject({ kind: 'next' })
    expect(at(10 * 60 + 29, own)).toBeNull()
    const none = [{ ...item('Call', '11:00', null), remind_minutes: 0 }]
    expect(at(10 * 60 + 59, none)).toBeNull()
  })
})

describe('nowLineAt', () => {
  it('goes between tasks, and not inside one', () => {
    expect(nowLineAt(plan, 8 * 60)).toBe(0)
    expect(nowLineAt(plan, 10 * 60 + 40)).toBe(1)
    expect(nowLineAt(plan, 9 * 60 + 5)).toBe(-1)
    expect(nowLineAt(plan, 22 * 60)).toBe(3)
  })
})
