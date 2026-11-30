/**
 * Where "now" is in today's plan: the timed task going on (with how far it is), or the
 * next one. Times are the plan's local "HH:MM"; a timed task without an end counts as half
 * an hour, as on the server (features/day_plan/timing.py).
 */
import type { PlanItem } from './api'

export const DEFAULT_BLOCK_MIN = 30

/** Minutes since midnight of "HH:MM". */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

export function endOf(item: Pick<PlanItem, 'start' | 'end'>): number {
  return item.end ? minutesOf(item.end) : Math.min(24 * 60 - 1, minutesOf(item.start!) + DEFAULT_BLOCK_MIN)
}

export function hhmmOf(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
}

export type Now =
  | { kind: 'current'; item: PlanItem; until: string; progress: number }
  | { kind: 'next'; item: PlanItem; at: string }
  | null

/** The timed tasks in time order. */
export function timed(items: readonly PlanItem[]): PlanItem[] {
  return items.filter((i) => i.start).sort((a, b) => minutesOf(a.start!) - minutesOf(b.start!))
}

/** The open timed task going on at `minutes`, else the next open one today. Finished
 *  tasks are skipped: ticking one off early moves on to what comes next. */
export function nowIn(items: readonly PlanItem[], minutes: number): Now {
  const open = timed(items).filter((i) => !i.done)
  const current = open.find((i) => minutesOf(i.start!) <= minutes && minutes < endOf(i))
  if (current) {
    const start = minutesOf(current.start!), end = endOf(current)
    return { kind: 'current', item: current, until: hhmmOf(end), progress: Math.min(1, Math.max(0, (minutes - start) / Math.max(1, end - start))) }
  }
  const next = open.find((i) => minutesOf(i.start!) > minutes)
  return next ? { kind: 'next', item: next, at: next.start! } : null
}

/** The Day plan setting's reminder when neither the task nor the settings say (minutes). */
export const DEFAULT_REMIND_MIN = 5

/**
 * What the Dynamic Island shows of the plan: "Next" only from the task's reminder (its own
 * `remind_minutes`, else the Day plan setting) until it starts; nothing the rest of the
 * time, nor while a task is going on (its start is a short alert of its own, see
 * useDayPlanNow). Home, Upcoming and Tasks show what is next all day.
 */
export function islandPlan(now: Now, minutes: number, remindDefault: number = DEFAULT_REMIND_MIN): Now {
  if (!now || now.kind !== 'next') return null
  const before = now.item.remind_minutes ?? remindDefault
  const left = minutesOf(now.at) - minutes
  return left > 0 && left <= before ? now : null
}

/** Where the now-line goes among the timed tasks: before the first one that starts later
 *  (its index), or after the last (the length); -1 inside a task (that row shows it). */
export function nowLineAt(items: readonly PlanItem[], minutes: number): number {
  const list = timed(items)
  if (list.some((i) => minutesOf(i.start!) <= minutes && minutes < endOf(i))) return -1
  const at = list.findIndex((i) => minutesOf(i.start!) > minutes)
  return at < 0 ? list.length : at
}

export function minutesNow(date: Date): number {
  return date.getHours() * 60 + date.getMinutes()
}

/** How much of a planned day was done, as a colour level: 0 (nothing) to 3 (all); -1 for
 *  a day without a plan (the Days view leaves it empty). */
export function levelOf(done: number, planned: number): number {
  if (planned <= 0) return -1
  const ratio = done / planned
  return ratio >= 1 ? 3 : ratio >= 0.6 ? 2 : ratio > 0 ? 1 : 0
}
