// Something on its way is shown by the loading mark or by outlines of its rows (LoadingRows.tsx), never by the word
// Loading (Xipz, 24 Nov). The word is only heard, as a label.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const SHOWN = [/>\s*Loading\b/, /['"`]Loading\b[^'"`]*(?:…|\.\.\.)['"`]/]

test('no screen says Loading in words', () => {
  const said = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')
    .flatMap((line, i) => (SHOWN.some((r) => r.test(line)) ? [`${f}:${i + 1} ${line.trim().slice(0, 100)}`] : [])))
  expect(said).toEqual([])
})
