// The day of a reminder or a scheduled message, inside a sentence of the app: "Message scheduled for tomorrow 09:00."
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { remindSaid, remindTime } from '../web/src/remind.ts'

const now = new Date(2026, 11, 23, 12).getTime(), day = 86_400_000

test('a day that begins with a capital alone has none inside a sentence', () => {
  expect(remindTime(now + day, now)).toMatch(/^Tomorrow /)
  expect(remindSaid(now + day, now)).toMatch(/^tomorrow /)
  expect(remindSaid(now - day, now)).toMatch(/^yesterday /)
  // A weekday and a month keep theirs.
  expect(remindSaid(now + 3 * day, now)).toBe(remindTime(now + 3 * day, now))
  expect(remindSaid(now + 3_600_000, now)).toBe(remindTime(now + 3_600_000, now))
})

test('no sentence of the app takes the capital one', () => {
  const src = path.resolve(import.meta.dirname, '../web/src')
  const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
  const wrong = files.flatMap((f) => fs.readFileSync(path.join(src, f), 'utf8').split('\n').flatMap((line, i) => (/[a-z] \$?\{remindTime\(/.test(line) ? [`${f}:${i + 1}`] : [])))
  expect(wrong).toEqual([])
})
