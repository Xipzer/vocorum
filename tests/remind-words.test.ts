// The day of a reminder or a scheduled message, inside a sentence of the app: "Message scheduled for tomorrow 09:00."
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { remindOptions, remindSaid, remindTime } from '../web/src/remind.ts'
import { clock } from '../web/src/time-format.ts'

const now = new Date(2026, 11, 23, 12).getTime(), day = 86_400_000

test('a day that begins with a capital alone has none inside a sentence', () => {
  expect(remindTime(now + day, now)).toMatch(/^Tomorrow /)
  expect(remindSaid(now + day, now)).toMatch(/^tomorrow /)
  expect(remindSaid(now - day, now)).toMatch(/^yesterday /)
  // A weekday and a month keep theirs.
  expect(remindSaid(now + 3 * day, now)).toBe(remindTime(now + 3 * day, now))
  expect(remindSaid(now + 3_600_000, now)).toBe(remindTime(now + 3_600_000, now))
})

test('tomorrow, yesterday and a weekday run on over the end of the year, and only a day a year off has its year', () => {
  const at = (year: number, month: number, date: number, hour = 9, minute = 0) => new Date(year, month - 1, date, hour, minute).getTime()
  const before = at(2026, 12, 31, 23, 58), after = at(2027, 1, 1, 0, 3), first = at(2027, 1, 1), monday = at(2027, 1, 4), last = at(2026, 12, 31)
  expect([first, monday].map((t) => remindTime(t, before))).toEqual([`Tomorrow ${clock(first)}`, `Mon ${clock(monday)}`])
  expect(remindOptions(new Date(before)).slice(-2).map((o) => o.at)).toEqual([first, monday])
  expect([first, last].map((t) => remindTime(t, after))).toEqual([clock(first), `Yesterday ${clock(last)}`])
  expect([at(2027, 3, 1), at(2026, 12, 4), at(2027, 12, 31)].map((t) => /\b20\d\d\b/.exec(remindTime(t, after))?.[0])).toEqual([undefined, undefined, '2027'])
})

test('no sentence of the app takes the capital one', () => {
  const src = path.resolve(import.meta.dirname, '../web/src')
  const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
  const wrong = files.flatMap((f) => fs.readFileSync(path.join(src, f), 'utf8').split('\n').flatMap((line, i) => (/[a-z] \$?\{remindTime\(/.test(line) ? [`${f}:${i + 1}`] : [])))
  expect(wrong).toEqual([])
})
