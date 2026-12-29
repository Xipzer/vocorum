// Times, dates and numbers as text, in the time format chosen in Appearance. No DOM here: the schedule
// words read by the hub's own tests use it too. text.ts gives these to the app.

import { useSyncExternalStore } from 'react'
import { duration } from '../../src/duration.ts'
import { hubNow } from './hub-clock.ts'

// The app speaks English, so its months, weekdays and figures do too, whatever the browser speaks. Every date and number asks
// this one place which English that is (tests/time-words.test.ts holds it): an English browser keeps its own, and any other has
// the day and the month in the order its own dates have them.
const own = new Intl.DateTimeFormat().resolvedOptions().locale
export function englishFor(language: string) {
  if (/^en\b/i.test(language)) return language
  const parts = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short' }).formatToParts(0).map((p) => p.type)
  return parts.indexOf('month') < parts.indexOf('day') ? 'en-US' : 'en-GB'
}
export const ENGLISH = englishFor(own)
// Figures alone are in one way for all, as the money and the sizes are and the hub's own: "1,234.5" is "1 234,5" in South Africa's.
const numbers = new Intl.NumberFormat('en-GB')
/** A number: "1,234". */
export const numberText = (n: number) => numbers.format(n)
/** The time zone of this device: "Europe/London". */
export const timeZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone

// Discord's Appearance setting "Time format": Auto (the device's language decides), 12-hour or
// 24-hour. Saved on this device; every time the app writes goes through the formatters below.
export type TimeFormat = 'auto' | '12' | '24'
const TIME_FORMAT = 'timeFormat'
// The device's storage where there is one (a page); none in Node, where the format starts as Auto.
const storage = (globalThis as { localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } }).localStorage
export const keptTimeFormat = (): TimeFormat => {
  const v = storage?.getItem(TIME_FORMAT) ?? null
  return v === '12' || v === '24' ? v : 'auto'
}
let timeFormat = keptTimeFormat()
const timeListeners = new Set<() => void>()
export const savedTimeFormat = () => timeFormat
export function saveTimeFormat(next: TimeFormat) {
  if (next === 'auto') storage?.removeItem(TIME_FORMAT)
  else storage?.setItem(TIME_FORMAT, next)
  timeFormat = next
  lookAtTimes()
}
/** The time format, for a component whose text holds times: it draws again when the choice changes. */
export const useTimeFormat = () => useSyncExternalStore(onTimes, savedTimeFormat)

// What a written time hangs on besides itself: the format, the day it is ("Today") and the zone the device is in. day-turn.ts looks
// for a new day or zone while a page stands open.
const hangsOn = () => `${timeFormat} ${new Date().toDateString()} ${timeZone()}`
let times = hangsOn()
export const timesNow = () => times
export const onTimes = (l: () => void) => (timeListeners.add(l), () => void timeListeners.delete(l))
export function lookAtTimes() {
  if (times === hangsOn()) return
  times = hangsOn()
  formats = {}
  for (const l of [...timeListeners]) l()
}
const twelveHour = () => (timeFormat === 'auto' ? /^h1[12]$/.test(new Intl.DateTimeFormat(own, { hour: 'numeric' }).resolvedOptions().hourCycle ?? '') : timeFormat === '12')
/** The hour fields of any time the app writes: "5:05 PM" in 12-hour, "17:05" in 24-hour. */
export const hourOptions = (): Intl.DateTimeFormatOptions => (twelveHour() ? { hour: 'numeric', minute: '2-digit', hour12: true } : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
/** The hour cycle alone, for a date and time styled by the language (timeStyle). */
export const hourCycle = (): Intl.DateTimeFormatOptions => (twelveHour() ? { hour12: true } : { hourCycle: 'h23' })

// Dates as text. toLocaleString and its kin build a new formatter on every call (20 to 50
// microseconds each), and rows ask on every redraw: one formatter of each kind is kept instead,
// and made again when the computer's time zone or summer time changes, since a formatter keeps
// the zone it was made in, or when the time format changes.
const KINDS = {
  time: () => hourOptions(), // 15:45 or 3:45 PM
  seconds: () => ({ ...hourOptions(), second: '2-digit' }), // 15:45:09
  hour: () => ({ hour: 'numeric', hour12: true }), // 3 PM
  date: () => ({}), // 24/11/2026
  stamp: () => ({ dateStyle: 'medium', timeStyle: 'short', ...hourCycle() }), // 24 Nov 2026, 15:45
  day: () => ({ weekday: 'short', day: 'numeric', month: 'short', ...hourOptions() }), // Fri 4 Dec 12:05
  when: () => ({ day: 'numeric', month: 'short', ...hourOptions() }), // 4 Dec, 12:05
  weekday: () => ({ weekday: 'short' }), // Fri
  longWeekday: () => ({ weekday: 'long' }), // Friday
  weekTime: () => ({ weekday: 'short', ...hourOptions() }), // Fri 12:05
  dayMonth: () => ({ day: 'numeric', month: 'short' }), // day and short month
  dayYear: () => ({ day: 'numeric', month: 'short', year: 'numeric' }), // the same with its year
  longDay: () => ({ day: 'numeric', month: 'long', year: 'numeric' }), // with the whole month
  longDayMonth: () => ({ day: 'numeric', month: 'long' }), // the whole month, no year
  namedDay: () => ({ weekday: 'long', day: 'numeric', month: 'long' }), // the same with its weekday
  full: () => ({ dateStyle: 'full', timeStyle: 'short', ...hourCycle() }), // Saturday 12 December 2026 at 09:41
} satisfies Record<string, () => Intl.DateTimeFormatOptions>
let offset = NaN
let formats: Partial<Record<string, Intl.DateTimeFormat>> = {}
// A day and a month alone are read as the nearest such day: as a year begins, one of its last month is the one just gone. One that
// is nearly a year off, or more, has its year with it.
const NO_YEAR = new Set<keyof typeof KINDS>(['day', 'when', 'dayMonth', 'longDayMonth'])
const FAR = 330 * 86_400_000
export const needsYear = (t: When, seen = hubNow()) => Math.abs(at(t).getTime() - seen) > FAR
export function formatted(date: Date, kind: keyof typeof KINDS, seen = hubNow()): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date'
  const now = new Date().getTimezoneOffset()
  if (now !== offset) {
    offset = now
    formats = {}
  }
  const year = NO_YEAR.has(kind) && needsYear(date, seen)
  return (formats[year ? `${kind} year` : kind] ??= new Intl.DateTimeFormat(ENGLISH, { ...KINDS[kind](), ...(year && { year: 'numeric' }) })).format(date)
}
type When = string | number | Date
const at = (t: When) => (t instanceof Date ? t : new Date(t))
/** A time of day: "15:45", or "3:45 PM" in 12-hour. */
export const clock = (t: When) => formatted(at(t), 'time')
/** A time of day to the second, for logs. */
export const clockSeconds = (t: When) => formatted(at(t), 'seconds')
/** A day of the month and a time: "4 Dec, 12:05". */
export const dateTime = (t: When, now?: number) => formatted(at(t), 'when', now)
/** An hour and minute on the clock, of no zone in particular (a schedule's "09:00 UTC"). */
export const wallClock = (hour: number, minute: number) => clock(new Date(2000, 0, 1, hour, minute))
/** A weekday and a time: "Fri 12:05". */
export const weekdayTime = (t: When) => formatted(at(t), 'weekTime')
/** A time ahead, after "until": "09:00", with its day once that could be read as another day's 09:00: "Fri 09:00", "4 Dec, 09:00". */
export const untilTime = (t: number, now = hubNow()) => (t - now < 23 * 3_600_000 ? clock(t) : t - now < 6 * 86_400_000 ? weekdayTime(t) : dateTime(t, now))
/** A time gone by, after "from": "20:53" of today, else with its day: "4 Dec, 12:05". */
export const fromTime = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? clock(t) : dateTime(t))
/** The same, and of the day before in words: "yesterday 22:10". */
export const seenTime = (t: number) => (nearDay(t) === 'Yesterday' ? `yesterday ${clock(t)}` : fromTime(t))
// A day and time without the separators some languages put between them: "Fri 4 Dec 12:05".
export const dayTime = (date: Date) => formatted(date, 'day').replace(/,/g, '')
export const shortDate = (date: Date) => formatted(date, 'date')
/** A day alone: "4 Dec", "4 Dec 2026", "4 December 2026". */
export const dayMonth = (t: When, now?: number) => formatted(at(t), 'dayMonth', now)
export const dayYear = (t: When) => formatted(at(t), 'dayYear')
export const longDay = (t: When) => formatted(at(t), 'longDay')
/** A day as the calendar writes it for machines, and a search: "2026-12-04". */
export const dayKey = (t: When) => { const d = at(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
/** How many days of the calendar `t` is after `now`; a day on which the clocks change is one, too. */
export const daysOff = (t: When, now: When) => Math.round((new Date(at(t)).setHours(12, 0, 0, 0) - new Date(at(now)).setHours(12, 0, 0, 0)) / 86_400_000)
/** Of a message in a list: today's by its time, an older one's by its day. */
export const when = (t: When) => (nearDay(t) === 'Today' ? clock(t) : dayMonth(t))
/** Today and yesterday by their names; an older day has none, and whoever asks writes its date. */
export function nearDay(t: When, now = new Date()): 'Today' | 'Yesterday' | '' {
  const day = at(t).toDateString(), before = new Date(now)
  if (day === before.toDateString()) return 'Today'
  before.setDate(before.getDate() - 1)
  return day === before.toDateString() ? 'Yesterday' : ''
}
/** The line over what was written on a day, in every chat and list: "Today", "Yesterday", "4 December 2026". */
export const dayLine = (t: When) => nearDay(t) || longDay(t)
/** In a sentence: "yesterday", "on 24 Dec". */
export const onDay = (t: When) => nearDay(t).toLowerCase() || `on ${dayMonth(t)}`
// The whole date and time, as Discord's tooltip on a message's time and its <t:…:F> stamps read.
export const fullStamp = (iso: string) => formatted(new Date(iso), 'full')

// How long ago, and how long until. One count for all of it, so one moment has one number wherever it is shown. What has passed is
// cut and what is left is rounded up, both at the smallest unit shown: two hours are "2h" ago once they are over, and "2h" left until then.
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, MONTH = 30 * DAY
const count = (ms: number): [number, 'm' | 'h' | 'd'] | null => (ms < MINUTE ? null : ms < HOUR ? [Math.floor(ms / MINUTE), 'm'] : ms < DAY ? [Math.floor(ms / HOUR), 'h'] : [Math.floor(ms / DAY), 'd'])
/** An age in a row: "now", "4m", "3h", "2d". */
export const ageIn = (ms: number) => count(ms)?.join('') ?? 'now'
/** How long ago on the card of a thread or a post, where it is Discord's: "just now", "4m ago", "3h ago", "2d ago", "4 Dec". */
export function agoIn(t: When, now = hubNow()): string {
  const ms = now - at(t).getTime()
  return ms < MINUTE ? 'just now' : ms < MONTH ? `${ageIn(ms)} ago` : dayMonth(t, now)
}
const inWords = (ms: number) => { const [n, unit] = count(ms)!; return `${n} ${unit === 'm' ? 'min' : unit === 'h' ? 'h' : n === 1 ? 'day' : 'days'}` }
/** The same in a sentence: "just now", "2 min ago", "3 h ago", "2 days ago", "4 Dec". Where the hub's clock is ahead of this one, "just now". */
export function relative(t: When, now = hubNow()): string {
  const ms = now - at(t).getTime()
  return ms < MINUTE ? 'just now' : ms < MONTH ? `${inWords(ms)} ago` : dayMonth(t, now)
}
// This device's clock may be some seconds behind the hub's: a day that has just begun is not two for that.
const BEHIND = 5000
const up = (ms: number, unit: number) => Math.max(1, Math.ceil((ms - BEHIND) / unit)) * unit
const oneUnit = (ms: number) => (up(ms, MINUTE) < HOUR ? up(ms, MINUTE) : up(ms, HOUR) < DAY ? up(ms, HOUR) : up(ms, DAY))
/** How long something still takes, or stays: "5m", "1h 59m", "2d 10h". */
export const timeLeft = (ms: number) => duration(up(ms, up(ms, MINUTE) < DAY ? MINUTE : HOUR), 'minute')
/** The same in one unit, as on a poll of Discord's: "5m", "2h", "3d". */
export const leftIn = (ms: number) => ageIn(oneUnit(ms))
/** The same on a clock that is watched: "9:41". */
export const clockLeft = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
/** How long until, in a sentence: "now", "in 5 min", "in 3 h", "in 2 days". */
export const ahead = (t: When, now = hubNow()) => { const ms = at(t).getTime() - now; return ms <= 0 ? 'now' : `in ${inWords(oneUnit(ms))}` }
/** How long ago in a list, as Discord's has it: "now", "5m", "2h", "3d", "4 Dec". */
export const shortAgo = (t: When, now = hubNow()) => (now - at(t).getTime() < MONTH ? ageIn(now - at(t).getTime()) : dayMonth(t, now))
/** As Discord's Messages list: a month of days, then months ("2mo") and years ("1y"). */
export function listAgo(t: When, now = hubNow()) {
  const days = Math.floor((now - at(t).getTime()) / DAY)
  return days < 30 ? shortAgo(t, now) : days < 365 ? `${Math.floor(days / 30)}mo` : `${Math.floor(days / 365)}y`
}
