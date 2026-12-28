// "Are you sure?" is one question everywhere (web/src/Confirm.tsx, drawn by Sheet.tsx): a title, a grey line at most and one
// button over its whole width. Leaving it is Cancel. A page, a row or a menu that wrote its own would ask in another way again.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const root = path.join(import.meta.dirname, '..')
const own = ['web/src', 'max/web'].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d))
const files = own.flatMap((d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }).map((f) => path.join(d, f))).filter((f) => /\.tsx?$/.test(f)).map((f) => ({ name: path.relative(root, f), text: fs.readFileSync(f, 'utf8') }))
const where = (found: (text: string) => boolean, not: string[] = []) => files.filter((f) => !not.some((n) => f.name.endsWith(n)) && found(f.text)).map((f) => f.name)

test('only the sheet draws a question', () => {
  expect(where((t) => /role=\{?["']alertdialog|'alertdialog'/.test(t), ['src/Sheet.tsx'])).toEqual([])
})
test('no dialog has a red button beside Cancel but the one card with more to read', () => {
  // A form he fills in before something is deleted has its button among its fields, not beside Cancel.
  const foot = /footer=\{[\s\S]{0,400}?>\s*Cancel\s*<[\s\S]{0,300}?button danger/
  expect(where((t) => foot.test(t) || /modal-footer[\s\S]{0,400}?>\s*Cancel\s*<[\s\S]{0,300}?danger/.test(t), ['src/Confirm.tsx'])).toEqual([])
})
test('a question in a sheet offers no Cancel: leaving it is that', () => {
  const asks = (t: string) => [...t.matchAll(/confirm: true/g)].some((m) => /label: 'Cancel'/.test(t.slice(m.index, m.index + 500).split('\n    })')[0]!))
  expect(where(asks)).toEqual([])
})
