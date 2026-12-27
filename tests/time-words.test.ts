// Times and days as the app writes them (web/src/time-format.ts): one moment has one form wherever it is shown.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clock, dateTime, dayLine, fromTime, longDay, nearDay, seenTime } from '../web/src/time-format.ts'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(15, 0, 20)) })
afterEach(() => { vi.useRealTimers() })

test('today and yesterday have their names, by the calendar and not by the hours between', () => {
  expect([at(15, 0, 1), at(14, 23, 59), at(14, 0, 1), at(13, 23, 59)].map(nearDay)).toEqual(['Today', 'Yesterday', 'Yesterday', ''])
  // The first day of a month: the day before is in the last one.
  vi.setSystemTime(new Date(2026, 11, 1, 9))
  expect(nearDay(new Date(2026, 10, 30, 22))).toBe('Yesterday')
})

test('the line over a day has its name, or else the whole date', () => {
  expect([at(15, 0, 1), at(14, 12), at(4, 12)].map(dayLine)).toEqual(['Today', 'Yesterday', longDay(at(4, 12))])
})

test('a time of today is the time alone, an older one has its day', () => {
  expect([fromTime(at(15, 0, 5)), fromTime(at(14, 22, 10)), seenTime(at(14, 22, 10))]).toEqual([clock(at(15, 0, 5)), dateTime(at(14, 22, 10)), `yesterday ${clock(at(14, 22, 10))}`])
})
