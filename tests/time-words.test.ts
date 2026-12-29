// Times and days as the app writes them (web/src/time-format.ts): one moment has one form wherever it is shown, in English.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ageIn, agoIn, ahead, clock, clockLeft, dateTime, dayLine, dayMonth, dayYear, englishFor, fromTime, leftIn, listAgo, longDay, nearDay, relative, seenTime, shortAgo, timeLeft } from '../web/src/time-format.ts'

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

test('what has passed is cut and what is left is rounded up, both at the smallest unit shown', () => {
  expect([2 * HOUR - 1000, 2 * HOUR].map((ms) => [ageIn(ms), leftIn(ms)])).toEqual([['1h', '2h'], ['2h', '2h']])
  for (const [ms, two, one, words] of [
    [20_000, '1m', '1m', 'in 1 min'],
    [5 * MIN + 20_000, '6m', '6m', 'in 6 min'],
    [59 * MIN + 30_000, '1h', '1h', 'in 1 h'],
    // A shell for two hours, just opened, and a minute later.
    [2 * HOUR - 1000, '2h', '2h', 'in 2 h'],
    [2 * HOUR - 61_000, '1h 59m', '2h', 'in 2 h'],
    [23 * HOUR + 59 * MIN + 30_000, '1d', '1d', 'in 1 day'],
    // The hour that is said stays until it is over.
    [6 * DAY + HOUR, '6d 1h', '7d', 'in 7 days'],
    [6 * DAY + 10 * MIN, '6d 1h', '7d', 'in 7 days'],
    [6 * DAY, '6d', '6d', 'in 6 days'],
    // This device's clock is two seconds behind the hub's: a day that has just begun is one.
    [DAY + 2000, '1d', '1d', 'in 1 day'],
  ] as const) expect([timeLeft(ms), leftIn(ms), ahead(Date.now() + ms)]).toEqual([two, one, words])
  expect([0, -MIN].map((ms) => ahead(Date.now() + ms))).toEqual(['now', 'now'])
  expect([10 * MIN, 10 * MIN - 1, 9 * MIN + 59_000, 4200, 0, -5].map(clockLeft)).toEqual(['10:00', '10:00', '9:59', '0:05', '0:00', '0:00'])
})

test('a month back it is the day itself, but for the list of messages, which counts on', () => {
  const month = Date.now() - 30 * DAY, year = Date.now() - 400 * DAY
  expect([month, year].map((t) => agoIn(t))).toEqual([dayMonth(month), dayYear(year)])
  expect([month, year].map((t) => relative(t))).toEqual([dayMonth(month), dayYear(year)])
  expect([shortAgo(month), listAgo(month), listAgo(year)]).toEqual([dayMonth(month), '1mo', '1y'])
})

test('a day and a month have their year only where another year could be meant', () => {
  const local = (year: number, month: number, day: number, hour = 9) => new Date(year, month - 1, day, hour).getTime(), year = /\b20\d\d\b/
  vi.setSystemTime(local(2027, 1, 1, 0))
  // The night the year changes: last evening and all that was written in December are the nearest ones, as is what comes in spring.
  for (const t of [local(2026, 12, 31, 23), local(2026, 12, 4), local(2026, 6, 30), local(2027, 3, 1)])
    for (const say of [dayMonth, dateTime, relative, shortAgo]) expect(say(t), `${say.name} of ${new Date(t).toISOString()}`).not.toMatch(year)
  // The last day of the year that begins is not the one that has just ended.
  expect([dayMonth, dateTime].map((say) => year.exec(say(local(2027, 12, 31)))?.[0])).toEqual(['2027', '2027'])
  expect([dayMonth, dateTime, relative, shortAgo].map((say) => year.exec(say(local(2025, 12, 31)))?.[0])).toEqual(['2025', '2025', '2025', '2025'])
  expect(dayMonth(local(2025, 12, 31))).toBe(dayYear(local(2025, 12, 31)))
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

test('no file counts for itself how long ago a thing was or how long it still takes, nor cuts what is left', () => {
  const byHand = /\$\{[^{}]*\} ?(?:[mhd]|mins?|hrs?|hours?|days?|minutes?) (?:ago|left)|\bin \$\{[^{}]*\} ?(?:[mhd]|mins?|hrs?|hours?|days?|minutes?)\b|\bin \$\{duration\(|\$\{duration\([^{}]*\} left/
  expect(['`${n} min ago`', '`next in ${s}m`', '`${h}h left`', "`resets in ${duration(ms, 'minute')}`", "`${duration(ms, 'minute')} left`"].filter((line) => !byHand.test(line))).toEqual([])
  expect(['`${relative(at)}`', '`resets in ${timeLeft(ms)}`', "`Working for ${duration(ms, 'minute')}`"].filter((line) => byHand.test(line))).toEqual([])
  // "Active 14 days ago" in a phone's search is Discord's own.
  expect(lines.filter((l) => byHand.test(l.line) && l.file !== 'SearchPage.tsx').map((l) => l.at), 'write what has passed with ageIn, agoIn or relative of time-format.ts, and what is left with ahead, timeLeft or leftIn').toEqual([])
})

test('a figure is written in one way on every device, as money and the hub have it', () => {
  // An English of its own has India (12,34,567) and South Africa (1 234 567).
  for (const language of ['en_IN.UTF-8', 'en_ZA.UTF-8', 'de_DE.UTF-8']) {
    const said = execFileSync(process.execPath, ['--input-type=module', '-e', `import { numberText } from ${JSON.stringify(path.resolve(import.meta.dirname, '../web/src/time-format.ts'))}; console.log(numberText(1234567.5))`], { env: { PATH: process.env['PATH'], LC_ALL: language }, encoding: 'utf8' })
    expect(said.trim(), language).toBe('1,234,567.5')
  }
})
