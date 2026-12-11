/**
 * What a captured line says, read without the model (docs/specs/34-capture.md).
 *
 * Like the Tasks page's quick add, only what is at the END of the text counts, so
 * "Read Friday Night Lights" stays a title. From the end backwards it reads: a day, a
 * time, a length (~45m), a repeat, a project (+name), tags (#tag), a priority (!high) and
 * a reminder (remind 15m), in any order, in English, Ukrainian, Russian or Norwegian
 * bokmål. The first word that is none of these ends the reading; everything before it is
 * the title.
 *
 *   parseCapture('Call the bank fri 14:00 !high')
 *   → title "Call the bank", Friday, 14:00, High
 *
 * `ignore` holds the parts whose chips were removed: their words stay in the title.
 */
import { addDays, today } from '@/features/tasks/dates'

export type PartKind = 'day' | 'time' | 'length' | 'repeat' | 'project' | 'tag' | 'priority' | 'reminder'

/** One recognised part: what it is, the words it was typed as, and what it means. */
export interface Part {
  kind: PartKind
  text: string
  /** A key that stays the same while the rest of the line is typed (for removing a chip). */
  id: string
}

export interface Capture {
  title: string
  /** YYYY-MM-DD */
  date: string | null
  /** HH:MM */
  time: string | null
  /** Minutes. */
  minutes: number | null
  /** An RFC 5545 rule (FREQ=WEEKLY;BYDAY=MO), as the tasks API takes it. */
  rrule: string | null
  /** What was typed after +, to be matched to a project by its name. */
  project: string | null
  tags: string[]
  /** 0 none, 1 low, 2 medium, 3 high. */
  priority: number
  /** Minutes before. */
  remind: number | null
  parts: Part[]
}

// Sunday first, as Date.getDay() counts.
const WEEKDAY_WORDS: string[][] = [
  ['sunday', 'sun', 'неділя', 'неділю', 'нд', 'воскресенье', 'вс', 'søndag', 'søn'],
  ['monday', 'mon', 'понеділок', 'пн', 'понедельник', 'mandag', 'man'],
  ['tuesday', 'tue', 'tues', 'вівторок', 'вт', 'вторник', 'tirsdag', 'tir'],
  ['wednesday', 'wed', 'середа', 'середу', 'ср', 'среда', 'среду', 'onsdag', 'ons'],
  ['thursday', 'thu', 'thur', 'thurs', 'четвер', 'чт', 'четверг', 'torsdag', 'tor'],
  ['friday', 'fri', "п'ятниця", "п'ятницю", 'пт', 'пятница', 'пятницу', 'fredag', 'fre'],
  ['saturday', 'sat', 'субота', 'суботу', 'сб', 'суббота', 'субботу', 'lørdag', 'lør'],
]
const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const TODAY = new Set(['today', 'сьогодні', 'сегодня'])
const TOMORROW = new Set(['tomorrow', 'tmrw', 'завтра'])
/** Two-word days: "i dag", "i morgen" (bokmål), "next week". */
const TWO_WORD_DAYS: Record<string, number> = { 'i dag': 0, 'i morgen': 1, 'next week': 7 }
/** "in 3 days", "через 3 дні", "om 3 dager": [lead word, unit words → days]. */
const IN_LEADS = new Set(['in', 'через', 'om'])
const UNITS: Record<string, number> = {
  day: 1, days: 1, день: 1, дні: 1, днів: 1, дня: 1, дней: 1, dag: 1, dager: 1,
  week: 7, weeks: 7, тиждень: 7, тижні: 7, тижнів: 7, неделю: 7, недели: 7, недель: 7, uke: 7, uker: 7,
}
/** "every": the words that start a repeat, and the plain periods after them. */
const EVERY = new Set(['every', 'кожного', 'кожної', 'кожен', 'кожну', 'каждый', 'каждую', 'каждое', 'hver', 'hvert'])
const PERIODS: Record<string, string> = {
  day: 'FREQ=DAILY', дня: 'FREQ=DAILY', день: 'FREQ=DAILY', dag: 'FREQ=DAILY',
  week: 'FREQ=WEEKLY', тижня: 'FREQ=WEEKLY', тиждень: 'FREQ=WEEKLY', неделю: 'FREQ=WEEKLY', uke: 'FREQ=WEEKLY',
  month: 'FREQ=MONTHLY', місяця: 'FREQ=MONTHLY', місяць: 'FREQ=MONTHLY', месяц: 'FREQ=MONTHLY', måned: 'FREQ=MONTHLY',
  weekday: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'робочого дня': 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'будний день': 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
}
/** "every monday" in the case each language uses after the word for every. */
const EVERY_DAYS: Record<string, number> = {
  понеділка: 1, вівторка: 2, середи: 3, четверга: 4, "п'ятниці": 5, суботи: 6, неділі: 0,
  понедельник: 1, вторник: 2, среду: 3, четверг: 4, пятницу: 5, субботу: 6, воскресенье: 0,
}
const PRIORITIES: Record<string, number> = { '!low': 1, '!medium': 2, '!med': 2, '!high': 3, '!1': 1, '!2': 2, '!3': 3 }
const REMIND = new Set(['remind', 'нагадай', 'нагадати', 'напомни', 'напомнить', 'påminn'])
/** Words that only lead up to a day or time: "pay rent by friday", "at 14:00". */
const LEAD_INS = new Set(['on', 'by', 'due', 'for', 'at', 'о', 'до', 'в', 'во', 'på', 'kl', 'kl.'])

const weekdayOf = (word: string): number => WEEKDAY_WORDS.findIndex((names) => names.includes(word))

/** The next such weekday from `now`: the same weekday typed on that day means a week on. */
function nextWeekday(index: number, now: string): string {
  const current = new Date(`${now}T12:00:00`).getDay()
  return addDays(now, (index - current + 7) % 7 || 7)
}

/** "12.12", "12/12", "12.12.2026", "2026-12-12" → YYYY-MM-DD (a past day of this year means next year). */
function dateOf(word: string, now: string): string | null {
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(word)
  if (m) return addDays(word, 0) === word ? word : null
  m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/.exec(word)
  if (!m) return null
  const day = Number(m[1])
  const month = Number(m[2])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : Number(now.slice(0, 4))
  let iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  if (!m[3] && iso < now) iso = `${year + 1}${iso.slice(4)}`
  return addDays(iso, 0) === iso ? iso : null
}

/** "14:00", "9:30", "9am", "2pm", "9.30" → HH:MM. */
function timeOf(word: string): string | null {
  let m = /^(\d{1,2})[:.](\d{2})$/.exec(word)
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return `${m[1].padStart(2, '0')}:${m[2]}`
  m = /^(\d{1,2})(?::(\d{2}))?(am|pm)$/.exec(word)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12 || Number(m[2] ?? 0) > 59) return null
  const hour = (Number(m[1]) % 12) + (m[3] === 'pm' ? 12 : 0)
  return `${String(hour).padStart(2, '0')}:${m[2] ?? '00'}`
}

/** "45m", "1h", "1h30m", "90хв", "1г" → minutes. */
function minutesOf(word: string): number | null {
  const m = /^(?:(\d+)(?:h|г|ч|t))?(?:(\d+)(?:m|min|хв|мин|м))?$/.exec(word)
  if (!m || (!m[1] && !m[2])) return null
  const total = Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)
  return total > 0 && total <= 24 * 60 ? total : null
}

export function parseCapture(text: string, now: string = today(), ignore: ReadonlySet<string> = new Set()): Capture {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const out: Capture = { title: '', date: null, time: null, minutes: null, rrule: null, project: null, tags: [], priority: 0, remind: null, parts: [] }
  const lower = (i: number) => (words[i] ?? '').toLowerCase()
  /** Take the last `n` words as a part. */
  const take = (kind: PartKind, n: number): boolean => {
    const typed = words.slice(words.length - n).join(' ')
    const id = `${kind}:${typed.toLowerCase()}`
    out.parts.unshift({ kind, text: typed, id })
    words.splice(words.length - n, n)
    // "… by friday", "… at 14:00": the word that led up to it goes with it.
    if ((kind === 'day' || kind === 'time') && words.length > 1 && LEAD_INS.has(lower(words.length - 1))) {
      out.parts[0] = { ...out.parts[0], text: `${words.pop()} ${typed}` }
    }
    return true
  }

  while (words.length > 1) {
    const last = lower(words.length - 1)
    const two = words.length > 2 ? `${lower(words.length - 2)} ${last}` : ''
    const three = words.length > 3 ? `${lower(words.length - 3)} ${two}` : ''
    // A repeat: "every monday", "every day", "кожного дня", "every week day".
    if (!out.rrule && two && EVERY.has(lower(words.length - 2))) {
      const day = weekdayOf(last) >= 0 ? weekdayOf(last) : EVERY_DAYS[last] ?? -1
      const rule = day >= 0 ? `FREQ=WEEKLY;BYDAY=${RRULE_DAYS[day]}` : PERIODS[last]
      if (rule && take('repeat', 2)) { out.rrule = rule; continue }
    }
    if (!out.rrule && three && EVERY.has(lower(words.length - 3)) && PERIODS[`${lower(words.length - 2)} ${last}`]) {
      if (take('repeat', 3)) { out.rrule = PERIODS[`${lower(words.length - 2)} ${last}`]; continue }
    }
    // In N days/weeks.
    if (!out.date && three && IN_LEADS.has(lower(words.length - 3)) && /^\d+$/.test(lower(words.length - 2)) && UNITS[last]) {
      const days = Number(lower(words.length - 2)) * UNITS[last]
      if (days <= 366 && take('day', 3)) { out.date = addDays(now, days); continue }
    }
    if (!out.date && two && two in TWO_WORD_DAYS) {
      if (take('day', 2)) { out.date = addDays(now, TWO_WORD_DAYS[two]); continue }
    }
    // A reminder: "remind 15m".
    if (out.remind === null && two && REMIND.has(lower(words.length - 2)) && minutesOf(last) !== null) {
      if (take('reminder', 2)) { out.remind = minutesOf(last); continue }
    }
    if (!out.date && (TODAY.has(last) || TOMORROW.has(last))) {
      if (take('day', 1)) { out.date = TODAY.has(last) ? now : addDays(now, 1); continue }
    }
    if (!out.date && weekdayOf(last) >= 0 && take('day', 1)) { out.date = nextWeekday(weekdayOf(last), now); continue }
    if (!out.date && dateOf(last, now) && take('day', 1)) { out.date = dateOf(last, now); continue }
    if (!out.time && timeOf(last) && take('time', 1)) { out.time = timeOf(last); continue }
    if (out.minutes === null && last.startsWith('~') && minutesOf(last.slice(1)) !== null) {
      if (take('length', 1)) { out.minutes = minutesOf(last.slice(1)); continue }
    }
    if (!out.priority && last in PRIORITIES && take('priority', 1)) { out.priority = PRIORITIES[last]; continue }
    if (/^#[\p{L}\p{N}_-]+$/u.test(last) && take('tag', 1)) { out.tags.unshift(last.slice(1)); continue }
    if (!out.project && /^\+[\p{L}\p{N}_-]+$/u.test(last) && take('project', 1)) { out.project = last.slice(1); continue }
    break
  }
  // Remove chips after parsing the whole suffix. Discarding a priority in
  // "tomorrow !high #work" must not silently discard the date to its left.
  if (ignore.size) {
    const kept: Part[] = []
    for (const part of out.parts) {
      if (!ignore.has(part.id)) {
        kept.push(part)
        continue
      }
      words.push(part.text)
      switch (part.kind) {
        case 'day': out.date = null; break
        case 'time': out.time = null; break
        case 'length': out.minutes = null; break
        case 'repeat': out.rrule = null; break
        case 'project': out.project = null; break
        case 'priority': out.priority = 0; break
        case 'reminder': out.remind = null; break
        case 'tag': out.tags = out.tags.filter((tag) => tag !== part.text.slice(1)); break
      }
    }
    out.parts = kept
  }
  out.title = words.join(' ')
  return out
}

/** Times, repeats and reminders need a date. Start a weekday series on
 * its first matching day, including today, unless the user chose a date. */
export function withDefaultDay(c: Capture, now: string = today()): Capture {
  if (c.date || (!c.time && !c.rrule && c.remind === null)) return c
  const weekdays = c.rrule?.split('BYDAY=')[1]?.split(',')
  if (!weekdays) return { ...c, date: now }
  const first = new Date(`${now}T12:00:00`).getDay()
  const offsets = weekdays.map((day) => (RRULE_DAYS.indexOf(day) - first + 7) % 7)
  return { ...c, date: addDays(now, Math.min(...offsets)) }
}
