import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'
import { moment } from '../web/src/plans.ts'
import { cronLabel } from '../web/src/remind.ts'
import { cadence } from '../web/src/schedule-words.ts'
import { dayMonth, saveTimeFormat } from '../web/src/time-format.ts'

// Times read in 24-hour here; the 12-hour test sets its own.
beforeEach(() => { saveTimeFormat('24'); vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 1, 12) }) })
afterEach(() => { vi.useRealTimers() })

// A device whose clock is UTC in winter, an hour ahead in summer.
const WINTER = Date.UTC(2026, 0, 12, 12), SUMMER = Date.UTC(2026, 6, 13, 12), zone = process.env['TZ']
beforeEach(() => { process.env['TZ'] = 'Europe/Lisbon' })
afterAll(() => { if (zone === undefined) delete process.env['TZ']; else process.env['TZ'] = zone })
const winter = (s: string) => cadence(s, undefined, WINTER), summer = (s: string) => cadence(s, undefined, SUMMER)

test('cadence: Kimaki routines in plain words', () => {
  expect(winter('0 9 * * 1 (UTC)')).toBe('Mondays at 09:00')
  expect(winter('30 18 * * *')).toBe('Every day at 18:30')
  expect(winter('0 6 * * 1-5 (UTC)')).toBe('Weekdays at 06:00')
  expect(winter('0 10 * * 0,6 (UTC)')).toBe('Weekends at 10:00')
  expect(winter('0 17 * * 1,3,5 (Europe/Lisbon)')).toBe('Mon, Wed, Fri at 17:00')
  expect(winter('0 9,17 * * * (UTC)')).toBe('Every day at 09:00 and 17:00')
  expect(winter('0 8 1 * * (UTC)')).toBe('Monthly on the 1st at 08:00')
  expect(winter('*/30 * * * * (UTC)')).toBe('Every 30 minutes')
  expect(winter('15 * * * * (UTC)')).toBe('Every hour at :15')
  expect(winter('0 */6 * * * (UTC)')).toBe('Every 6 hours at :00')
  expect(winter('0 9 * * 7 (UTC)')).toBe('Sundays at 09:00')
  // What it cannot read is shown as written.
  expect(winter('0 9 1 6 * (UTC)')).toBe('0 9 1 6 * (UTC)')
  expect(winter('0 9 * * MON (UTC)')).toBe('0 9 * * MON (UTC)')
  expect(winter('whenever')).toBe('whenever')
  // A zone nobody knows keeps its name and its own hours.
  expect(winter('0 9 * * 1 (Atlantis)')).toBe('Mondays at 09:00 Atlantis')
})

test('cadence: the hours and the day are those of this device, at the run they are said for', () => {
  expect(summer('0 7 * * * (UTC)')).toBe('Every day at 08:00')
  expect(summer('30 23 * * 1 (UTC)')).toBe('Tuesdays at 00:30')
  expect(summer('30 23 * * 0-4 (UTC)')).toBe('Weekdays at 00:30')
  expect(summer('0 9 * * 1 (America/New_York)')).toBe('Mondays at 14:00')
  expect(summer('0 9,23 * * * (UTC)')).toBe('Every day at 00:00 and 10:00')
  expect(summer('30 23 5 * * (UTC)')).toBe('Monthly on the 6th at 00:30')
  // No one day is right for these here.
  expect(summer('0 9,23 * * 1 (UTC)')).toBe('0 9,23 * * 1 (UTC)')
  expect(summer('30 23 31 * * (UTC)')).toBe('30 23 31 * * (UTC)')
  process.env['TZ'] = 'Asia/Kolkata'
  expect(summer('0 7 * * * (UTC)')).toBe('Every day at 12:30')
  expect(summer('15 * * * * (UTC)')).toBe('Every hour at :45')
  process.env['TZ'] = 'America/New_York'
  expect(winter('0 2 * * 1 (UTC)')).toBe('Sundays at 21:00')
})

test('cadence: a one-off, and the hub’s own crons in this device’s time', () => {
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toBe(`Once, ${dayMonth(new Date(2026, 11, 2))} 14:00`)
  // The day as this device orders it, like the reminders beside it; that of the next year is said with it.
  expect(cadence(`at ${new Date(2027, 11, 2, 14, 0).toISOString()}`)).toBe(`Once, ${dayMonth(new Date(2027, 11, 2))} 14:00`)
  expect(cadence('0 9 * * 1', '', SUMMER)).toBe('Mondays at 09:00')
})

test('cadence: in 12-hour time when that is the time format chosen', () => {
  saveTimeFormat('12')
  expect(winter('0 9 * * 1 (UTC)')).toMatch(/^Mondays at 9:00\sAM$/)
  expect(winter('0 9,17 * * * (UTC)')).toMatch(/^Every day at 9:00\sAM and 5:00\sPM$/)
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toMatch(new RegExp(`^Once, ${dayMonth(new Date(2026, 11, 2))} 2:00\\s?PM$`, 'i'))
})

test('a repeat made in another zone is said with the days it falls on here', () => {
  const next = Date.UTC(2026, 11, 8, 1, 0)
  process.env['TZ'] = 'Asia/Kolkata'
  expect(cronLabel('0 17 * * 1,2,3,4,5', next, 'America/Los_Angeles')).toBe('Tue, Wed, Thu, Fri, Sat at 06:30')
  expect(cronLabel('0 9 * * *', next, 'Asia/Kolkata')).toBe('Every day at 09:00')
  expect(cronLabel('0 9 1 6 *', next, 'Asia/Kolkata')).toBe('Repeats (0 9 1 6 *)')
})

test('tomorrow is the next day of the calendar, also over a night in which the clocks change', () => {
  // The clocks go forward: the day has 23 hours, and 24 after 23:30 of the one before is the one after it.
  const late = new Date(2027, 2, 27, 23, 30).getTime()
  expect([28, 29].map((day) => moment(new Date(2027, 2, day, 0, 10).getTime(), late))).toEqual(['tomorrow 00:10', 'Mon 00:10'])
  // They go back: 24 hours after its first is still that day.
  const early = new Date(2027, 9, 31, 0, 10).getTime()
  expect(moment(new Date(2027, 10, 1, 9).getTime(), early)).toBe('tomorrow 09:00')
  expect(moment(new Date(2027, 9, 31, 0, 10).getTime(), new Date(2027, 10, 1, 9).getTime())).toBe('yesterday 00:10')
})
