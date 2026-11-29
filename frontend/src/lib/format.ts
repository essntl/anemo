/** Small display formatters shared across pages. */
import { dateLocale, t } from '@/lib/i18n'

/**
 * 42 → "42 s", 185 → "3 min 5 s", 7300 → "2 h 1 min".
 *
 * `style: 'timer'` is how long an answer or a tool call takes, the same while it
 * counts and once it is done: whole seconds, 42 → "42 s", 125 → "2 m 05 s",
 * 3780 → "1 h 03 m".
 */
export function formatDuration(seconds: number, opts: { style?: 'timer' } = {}): string {
  if (opts.style === 'timer') return formatTimer(seconds)
  const s = Math.round(seconds)
  if (s < 60) return t('{s} s', { s })
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 ? t('{m} min {s} s', { m, s: s % 60 }) : t('{m} min', { m })
  const h = Math.floor(m / 60)
  return m % 60 ? t('{h} h {m} min', { h, m: m % 60 }) : t('{h} h', { h })
}

function formatTimer(seconds: number): string {
  // Whole seconds, counted down: a live count never shows a second that hasn't passed.
  const s = Math.max(Math.floor(seconds), 0)
  if (s < 60) return t('{s} s', { s })
  const two = (n: number) => String(n).padStart(2, '0')
  const m = Math.floor(s / 60)
  if (m < 60) return t('{m} m {s} s', { m, s: two(s % 60) })
  return t('{h} h {m} m', { h: Math.floor(m / 60), m: two(m % 60) })
}

/** "14:03" today, "Yesterday 14:03", otherwise "12 Sep 14:03" (with the year if not this year). */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (d.getTime() >= startOfToday) return time
  if (d.getTime() >= startOfToday - 86_400_000) return t('Yesterday {time}', { time })
  const date = d.toLocaleDateString(dateLocale(), {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
  return `${date} ${time}`
}

/** A list row's time, as short as it gets under a day heading: "14:03" today and yesterday,
 *  the weekday ("Fri") in the past week, otherwise the date ("12 Sep", with the year if not this year). */
export function formatListTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const daysAgo = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime()
  if (d.getTime() >= daysAgo(1)) return d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })
  if (d.getTime() >= daysAgo(6)) return d.toLocaleDateString(dateLocale(), { weekday: 'short' })
  return d.toLocaleDateString(dateLocale(), {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

/** The day a date falls on, for list headings: "Today", "Yesterday", "Past week"
 *  (2 to 7 days ago), otherwise the date: "12 Sep" (with the year if not this year). */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  // Calendar days, not 24-hour blocks, so it stays right when the clocks change.
  const daysAgo = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n).getTime()
  if (d.getTime() >= daysAgo(0)) return t('Today')
  if (d.getTime() >= daysAgo(1)) return t('Yesterday')
  if (d.getTime() >= daysAgo(7)) return t('Past week')
  return d.toLocaleDateString(dateLocale(), {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

/** null (unknown price) → "unknown"; tiny amounts keep enough digits to be useful. */
export function formatCost(usd: number | null | undefined): string {
  if (usd == null) return t('unknown')
  if (usd === 0) return '$0'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  return `$${usd.toFixed(2)}`
}

/** 950 → "950", 12_345 → "12.3k", 2_500_000 → "2.5M". */
export function formatCount(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return t('{n}k', { n: (n / 1000).toFixed(n < 10_000 ? 1 : 0) })
  return t('{n}M', { n: (n / 1_000_000).toFixed(1) })
}

/** A time that is still to come: "Today 14:03", "Tomorrow 08:00", otherwise "Mon 12 Sep 08:00". */
export function formatUpcoming(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })
  // Calendar days, not 24-hour blocks: a day with a daylight-saving change is 23 or 25 hours.
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfThatDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((startOfThatDay - startOfToday) / 86_400_000)
  if (days === 0) return t('Today {time}', { time })
  if (days === 1) return t('Tomorrow {time}', { time })
  const date = d.toLocaleDateString(dateLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
  return `${date} ${time}`
}

/**
 * A file size: 512 B, 12 KB, 3.4 MB. `kbDecimals: 1` gives 12.1 KB (the file manager's
 * size column). An unknown size is an empty string.
 */
export function formatSize(bytes: number | null | undefined, opts: { kbDecimals?: 0 | 1 } = {}): string {
  if (bytes == null) return ''
  if (bytes < 1024) return t('{n} B', { n: bytes })
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024
    return t('{n} KB', { n: opts.kbDecimals ? kb.toFixed(opts.kbDecimals) : Math.round(kb) })
  }
  return t('{n} MB', { n: (bytes / 1024 / 1024).toFixed(1) })
}

/**
 * How long ago a time was, in the app's language: "just now", "5 min. ago", "3 days ago",
 * "2 years ago" (Intl.RelativeTimeFormat: no dictionary entries needed).
 */
export function formatAgo(iso: string, now = new Date()): string {
  const seconds = Math.round((new Date(iso).getTime() - now.getTime()) / 1000)
  const past = Math.abs(seconds)
  if (past < 45) return t('just now')
  const rtf = new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'always', style: 'short' })
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [['minute', 60], ['hour', 3600], ['day', 86_400], ['week', 604_800], ['month', 2_629_800], ['year', 31_557_600]]
  let unit = steps[0]
  for (const step of steps) if (past >= step[1] * (step[0] === 'minute' ? 0.75 : 1)) unit = step
  return rtf.format(Math.round(seconds / unit[1]), unit[0])
}

/**
 * How old something is, as short as it gets, for a crowded list row: "now", "5m", "3h",
 * "2d", "3w", "4 mths", "2y" (Intl narrow units, so "2 д" and the like in other languages).
 */
export function formatAge(iso: string, now = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000))
  if (seconds < 60) return t('now')
  const steps: [string, number][] = [['minute', 60], ['hour', 3600], ['day', 86_400], ['week', 604_800], ['month', 2_629_800], ['year', 31_557_600]]
  let unit = steps[0]
  for (const step of steps) if (seconds >= step[1]) unit = step
  const amount = Math.floor(seconds / unit[1])
  // A narrow month is "2m" in English, the same as minutes: months are spelled a little longer.
  return new Intl.NumberFormat(dateLocale(), { style: 'unit', unit: unit[0], unitDisplay: unit[0] === 'month' ? 'short' : 'narrow' }).format(amount)
}

/** A full date and time, e.g. for a tooltip: "12 Sep 2026, 14:03". */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' })
}
