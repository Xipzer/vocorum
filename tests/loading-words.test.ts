// Something on its way is shown by the loading mark or by outlines of its rows (LoadingRows.tsx), never by the word
// Loading. The word is only heard, as a label.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
const lines = (rules: readonly RegExp[], but: readonly string[] = []) => files.filter((f) => !but.includes(f)).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')
  .flatMap((line, i) => (rules.some((r) => r.test(line)) ? [`${f}:${i + 1} ${line.trim().slice(0, 100)}`] : [])))
const SHOWN = [/>\s*Loading\b/, /['"`]Loading\b[^'"`]*(?:…|\.\.\.)['"`]/]

test('no screen says Loading in words', () => expect(lines(SHOWN)).toEqual([]))

// What nobody knows the look of before it is there is PageWaits: the V in the middle of its room. What the app draws itself has its
// own outline (Outlines.tsx). Whether each is where it should be: loading-shape.browser.test.ts.
const PARTS = ['LoadingRows.tsx', 'Outlines.tsx']
test('what waits with the mark has it from the one part for it', () => {
  // The large mark by itself: in no middle, and there for a frame each time.
  expect(lines([/<LoadingMark(?![^>]*\bsize=)/], PARTS), 'PageWaits is the mark of a room').toEqual([])
  expect(lines([/className="[^"]*\bskeleton-/], PARTS), 'made-up lines of its own').toEqual([])
  expect(lines([/<WaitLine>\s*(Loading|Opening|Reading|Looking|Fetching|Searching|Checking|Getting)\b/], PARTS), 'words in place of what comes').toEqual([])
})
