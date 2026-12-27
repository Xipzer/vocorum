// Times and days as the app writes them (web/src/time-format.ts): one moment has one form wherever it is shown, in English.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ageIn, agoIn, ahead, clock, dateTime, dayLine, dayMonth, dayYear, englishFor, fromTime, listAgo, longDay, nearDay, relative, seenTime, shortAgo } from '../web/src/time-format.ts'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(at(15, 0, 20)) })
afterEach(() => { vi.useRealTimers() })

test('today and yesterday have their names, by the calendar and not by the hours between', () => {
  expect([at(15, 0, 1), at(14, 23, 59), at(14, 0, 1), at(13, 23, 59)].map((t) => nearDay(t))).toEqual(['Today', 'Yesterday', 'Yesterday', ''])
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

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
test('one moment has one number: every age is cut, never rounded', () => {
  for (const [ms, row, card, words] of [
    [0, 'now', 'just now', 'just now'],
    [59_999, 'now', 'just now', 'just now'],
    [2 * MIN + 40_000, '2m', '2m ago', '2 min ago'],
    [59 * MIN + 59_000, '59m', '59m ago', '59 min ago'],
    [90 * MIN, '1h', '1h ago', '1 h ago'],
    [23 * HOUR + 59 * MIN, '23h', '23h ago', '23 h ago'],
    [47 * HOUR, '1d', '1d ago', '1 day ago'],
    [3 * DAY + 20 * HOUR, '3d', '3d ago', '3 days ago'],
  ] as const) expect([ageIn(ms), agoIn(Date.now() - ms), relative(Date.now() - ms)]).toEqual([row, card, words])
  // The hub's clock is ahead of this one: what has been is never said to come.
  for (const ms of [5000, 5 * MIN]) expect([ageIn(-ms), agoIn(Date.now() + ms), relative(Date.now() + ms), shortAgo(Date.now() + ms)]).toEqual(['now', 'just now', 'just now', 'now'])
})

test('what is ahead is cut too, so it never comes sooner than said', () => {
  expect([20_000, 5 * MIN, 5 * MIN + 59_000, 3 * HOUR, 26 * HOUR, 3 * DAY].map((ms) => ahead(Date.now() + ms))).toEqual(['now', 'in 5 min', 'in 5 min', 'in 3 h', 'in 1 day', 'in 3 days'])
})

test('a month back it is the day itself, but for the list of messages, which counts on', () => {
  const month = Date.now() - 30 * DAY, year = Date.now() - 400 * DAY
  expect([month, year].map((t) => agoIn(t))).toEqual([dayMonth(month), dayYear(year)])
  expect([month, year].map((t) => relative(t))).toEqual([dayMonth(month), dayYear(year)])
  expect([shortAgo(month), listAgo(month), listAgo(year)]).toEqual([dayMonth(month), '1mo', '1y'])
})

test('an English browser keeps its own order of day and month, and any other has the order of its own dates', () => {
  const own = ['en-GB', 'en-US', 'en-AU', 'en-CA', 'en']
  expect(own.map(englishFor)).toEqual(own)
  expect(['de-DE', 'ar-EG', 'fr', 'pt-BR', 'ru-RU'].map(englishFor)).toEqual(Array(5).fill('en-GB'))
  expect(['ja-JP', 'zh-CN', 'ko-KR', 'hu-HU'].map(englishFor)).toEqual(Array(4).fill('en-US'))
})

// Every file of the app, line by line, but for the one place that may.
const web = path.resolve(import.meta.dirname, '../web/src')
const lines = (fs.readdirSync(web, { recursive: true }) as string[]).filter((file) => /\.tsx?$/.test(file) && file !== 'time-format.ts')
  .flatMap((file) => fs.readFileSync(path.join(web, file), 'utf8').split('\n').map((line, i) => ({ file, at: `${file}:${i + 1}`, line })))

test('no date and no number follows the language of the browser: every one asks time-format.ts, or names its English', () => {
  const loose = /(?:\.toLocale(?:Date|Time)?String|\bIntl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat|PluralRules|ListFormat|DurationFormat))\(\s*(?:\)|undefined|\[|navigator)/
  expect(loose.test('n.toLocaleString()') && loose.test("new Intl.DateTimeFormat(undefined, { hour: 'numeric' })") && !loose.test("n.toLocaleString('en-US')")).toBe(true)
  expect(lines.filter((l) => loose.test(l.line)).map((l) => l.at), 'write it with a function of time-format.ts').toEqual([])
})

test('no file works out for itself which day was yesterday', () => {
  const byHand = /86_?400_?000\)?\)\.toDateString\(\)|\.setDate\([^)]*\(\) - 1\)/
  expect(byHand.test('new Date(Date.now() - 86_400_000).toDateString()') && byHand.test('day.setDate(now.getDate() - 1)')).toBe(true)
  expect(lines.filter((l) => byHand.test(l.line)).map((l) => l.at), 'ask nearDay of time-format.ts').toEqual([])
})

test('no file counts for itself how long ago a thing was', () => {
  const byHand = /\$\{[^{}]*\} ?(?:[mhd]|mins?|hrs?|hours?|days?|minutes?) ago|\bin \$\{[^{}]*\} ?(?:[mhd]|mins?|hrs?|hours?|days?|minutes?)\b/
  expect(byHand.test('`${n} min ago`') && byHand.test('`next in ${s}m`') && !byHand.test('`${relative(at)}`')).toBe(true)
  // "Active 14 days ago" in a phone's search is Discord's own.
  expect(lines.filter((l) => byHand.test(l.line) && l.file !== 'SearchPage.tsx').map((l) => l.at), 'write it with ageIn, agoIn or relative of time-format.ts').toEqual([])
})
