import { afterAll, beforeEach, expect, test } from 'vitest'
import { cadence, relative } from '../web/src/schedule-words.ts'
import { saveTimeFormat } from '../web/src/time-format.ts'

// Times read in 24-hour here; the 12-hour test sets its own.
beforeEach(() => saveTimeFormat('24'))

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
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toBe('Once, 2 Dec 14:00')
  expect(cadence('0 9 * * 1', '', SUMMER)).toBe('Mondays at 09:00')
})

test('cadence: in 12-hour time when that is the time format chosen', () => {
  saveTimeFormat('12')
  expect(winter('0 9 * * 1 (UTC)')).toMatch(/^Mondays at 9:00\sAM$/)
  expect(winter('0 9,17 * * * (UTC)')).toMatch(/^Every day at 9:00\sAM and 5:00\sPM$/)
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toMatch(/^Once, 2 Dec 2:00\s?PM$/i)
})

test('relative: from now, either way', () => {
  const now = Date.UTC(2026, 11, 1, 12)
  expect(relative(now + 20_000, now)).toBe('now')
  expect(relative(now + 5 * 60_000, now)).toBe('in 5 min')
  expect(relative(now + 3 * 3_600_000, now)).toBe('in 3 h')
  expect(relative(now + 26 * 3_600_000, now)).toBe('in 1 day')
  expect(relative(now + 3 * 86_400_000, now)).toBe('in 3 days')
  expect(relative(now - 12 * 60_000, now)).toBe('12 min ago')
})
