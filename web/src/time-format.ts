// Times and dates as text, in the time format chosen in Appearance. No DOM here: the schedule
// words read by the hub's own tests use it too. text.ts gives these to the app.

import { useSyncExternalStore } from 'react'

// Discord's Appearance setting "Time format": Auto (the device's language decides), 12-hour or
// 24-hour. Saved on this device; every time the app writes goes through the formatters below.
export type TimeFormat = 'auto' | '12' | '24'
const TIME_FORMAT = 'timeFormat'
// The device's storage where there is one (a page); none in Node, where the format starts as Auto.
const storage = (globalThis as { localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } }).localStorage
const storedTimeFormat = (): TimeFormat => {
  const v = storage?.getItem(TIME_FORMAT) ?? null
  return v === '12' || v === '24' ? v : 'auto'
}
let timeFormat = storedTimeFormat()
const timeListeners = new Set<() => void>()
export const savedTimeFormat = () => timeFormat
export function saveTimeFormat(next: TimeFormat) {
  if (next === 'auto') storage?.removeItem(TIME_FORMAT)
  else storage?.setItem(TIME_FORMAT, next)
  timeFormat = next
  formats = {}
  for (const l of timeListeners) l()
}
/** The time format, for a component whose text holds times: it draws again when the choice changes. */
export const useTimeFormat = () => useSyncExternalStore((l) => (timeListeners.add(l), () => void timeListeners.delete(l)), savedTimeFormat)
const twelveHour = () => (timeFormat === 'auto' ? /^h1[12]$/.test(new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle ?? '') : timeFormat === '12')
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
  date: () => ({}), // 24/11/2026, as the computer writes it
  stamp: () => ({ dateStyle: 'medium', timeStyle: 'short', ...hourCycle() }), // 24 Nov 2026, 15:45
  day: () => ({ weekday: 'short', day: 'numeric', month: 'short', ...hourOptions() }), // Fri 4 Dec 12:05
  when: () => ({ day: 'numeric', month: 'short', ...hourOptions() }), // 4 Dec, 12:05
  weekday: () => ({ weekday: 'short' }), // Fri
  weekTime: () => ({ weekday: 'short', ...hourOptions() }), // Fri 12:05
  dayMonth: () => ({ day: 'numeric', month: 'short' }), // day and short month
  dayYear: () => ({ day: 'numeric', month: 'short', year: 'numeric' }), // the same with its year
  longDay: () => ({ day: 'numeric', month: 'long', year: 'numeric' }), // with the whole month
  full: () => ({ dateStyle: 'full', timeStyle: 'short', ...hourCycle() }), // Saturday 12 December 2026 at 09:41
} satisfies Record<string, () => Intl.DateTimeFormatOptions>
let offset = NaN
let formats: Partial<Record<keyof typeof KINDS, Intl.DateTimeFormat>> = {}
export function formatted(date: Date, kind: keyof typeof KINDS): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date'
  const now = new Date().getTimezoneOffset()
  if (now !== offset) {
    offset = now
    formats = {}
  }
  return (formats[kind] ??= new Intl.DateTimeFormat(undefined, KINDS[kind]())).format(date)
}
type When = string | number | Date
const at = (t: When) => (t instanceof Date ? t : new Date(t))
/** A time of day: "15:45", or "3:45 PM" in 12-hour. */
export const clock = (t: When) => formatted(at(t), 'time')
/** A time of day to the second, for logs. */
export const clockSeconds = (t: When) => formatted(at(t), 'seconds')
/** A day of the month and a time: "4 Dec, 12:05". */
export const dateTime = (t: When) => formatted(at(t), 'when')
/** An hour and minute on the clock, of no zone in particular (a schedule's "09:00 UTC"). */
export const wallClock = (hour: number, minute: number) => clock(new Date(2000, 0, 1, hour, minute))
/** A weekday and a time: "Fri 12:05". */
export const weekdayTime = (t: When) => formatted(at(t), 'weekTime')
/** A time ahead, after "until": "09:00", with its day once that could be read as another day's 09:00: "Fri 09:00", "4 Dec, 09:00". */
export const untilTime = (t: number, now = Date.now()) => (t - now < 23 * 3_600_000 ? clock(t) : t - now < 6 * 86_400_000 ? weekdayTime(t) : dateTime(t))
/** A time gone by, after "from": "20:53" of today, else with its day: "4 Dec, 12:05". */
export const fromTime = (t: number) => (new Date(t).toDateString() === new Date().toDateString() ? clock(t) : dateTime(t))
/** The same, and of the day before in words: "yesterday 22:10". */
export const seenTime = (t: number) => (new Date(t).toDateString() === new Date(Date.now() - 86_400_000).toDateString() ? `yesterday ${clock(t)}` : fromTime(t))
// A day and time without the separators some languages put between them: "Fri 4 Dec 12:05".
export const dayTime = (date: Date) => formatted(date, 'day').replace(/,/g, '')
export const shortDate = (date: Date) => formatted(date, 'date')
/** A day alone: "4 Dec", "4 Dec 2026", "4 December 2026". */
export const dayMonth = (t: When) => formatted(at(t), 'dayMonth')
export const dayYear = (t: When) => formatted(at(t), 'dayYear')
export const longDay = (t: When) => formatted(at(t), 'longDay')
/** Today and yesterday by their names; an older day has none, and whoever asks writes its date. */
export function nearDay(t: When): 'Today' | 'Yesterday' | '' {
  const day = at(t).toDateString(), before = new Date()
  if (day === before.toDateString()) return 'Today'
  before.setDate(before.getDate() - 1)
  return day === before.toDateString() ? 'Yesterday' : ''
}
/** The line over what was written on a day, in every chat and list: "Today", "Yesterday", "4 December 2026". */
export const dayLine = (t: When) => nearDay(t) || longDay(t)
// The whole date and time, as Discord's tooltip on a message's time and its <t:…:F> stamps read.
export const fullStamp = (iso: string) => formatted(new Date(iso), 'full')
