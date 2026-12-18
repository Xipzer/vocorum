import { beforeEach, expect, test } from 'vitest'
import { cadence, relative } from '../web/src/schedule-words.ts'
import { saveTimeFormat } from '../web/src/time-format.ts'

// Times read in 24-hour here; the 12-hour test sets its own.
beforeEach(() => saveTimeFormat('24'))

test('cadence: Kimaki routines in plain words, with their zone', () => {
  expect(cadence('0 9 * * 1 (UTC)')).toBe('every Monday 09:00 UTC')
  expect(cadence('30 18 * * * (UTC)')).toBe('every day 18:30 UTC')
  expect(cadence('0 6 * * 1-5 (UTC)')).toBe('weekdays 06:00 UTC')
  expect(cadence('0 10 * * 0,6 (UTC)')).toBe('weekends 10:00 UTC')
  expect(cadence('0 17 * * 1,3,5 (Europe/London)')).toBe('every Mon, Wed, Fri 17:00 Europe/London')
  expect(cadence('0 9,17 * * * (UTC)')).toBe('every day 09:00 and 17:00 UTC')
  expect(cadence('0 8 1 * * (UTC)')).toBe('monthly on the 1st 08:00 UTC')
  expect(cadence('*/30 * * * * (UTC)')).toBe('every 30 minutes')
  expect(cadence('15 * * * * (UTC)')).toBe('every hour at :15')
  expect(cadence('0 */6 * * * (UTC)')).toBe('every 6 hours at :00')
  expect(cadence('0 9 * * 7 (UTC)')).toBe('every Sunday 09:00 UTC')
  // What it cannot read is shown as written.
  expect(cadence('0 9 1 6 * (UTC)')).toBe('0 9 1 6 * (UTC)')
  expect(cadence('0 9 * * MON (UTC)')).toBe('0 9 * * MON (UTC)')
  expect(cadence('whenever')).toBe('whenever')
})

test('cadence: a one-off, and the hub’s own crons in this device’s time', () => {
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toBe('once, 2 Dec 14:00')
  expect(cadence('0 9 * * 1', '')).toBe('every Monday 09:00')
})

test('cadence: in 12-hour time when that is the time format chosen', () => {
  saveTimeFormat('12')
  expect(cadence('0 9 * * 1 (UTC)')).toMatch(/^every Monday 9:00\sAM UTC$/)
  expect(cadence('0 9,17 * * * (UTC)')).toMatch(/^every day 9:00\sAM and 5:00\sPM UTC$/)
  expect(cadence(`at ${new Date(2026, 11, 2, 14, 0).toISOString()}`)).toMatch(/^once, 2 Dec 2:00\s?PM$/i)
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
