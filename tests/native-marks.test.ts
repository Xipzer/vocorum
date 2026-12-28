// What the browser would draw in a look of its own is drawn as the app draws it: a check box (Check.tsx), and the sign that
// empties a search field (27-states.css).
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.resolve(import.meta.dirname, '../web/src')
const files = fs.readdirSync(root, { recursive: true }) as string[]
const naming = (ending: RegExp, what: RegExp) => files.filter((f) => ending.test(f) && what.test(fs.readFileSync(path.join(root, f), 'utf8'))).sort()

test('a check box is the app\u2019s own part', () => {
  // ShareWith.tsx has the same mark in a row of its own, at its end.
  expect(naming(/\.tsx$/, /type="checkbox"/)).toEqual(['Check.tsx', 'guests/ShareWith.tsx'])
})

test('one sign empties every search field', () => {
  expect(naming(/\.css$/, /search-cancel-button/)).toEqual(['styles/27-states.css'])
})
