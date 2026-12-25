// The stylesheets' phone and wide layouts are web/src/breakpoints.ts's, written out as plain queries
// so that every bundler reads them (a name like (--phone) is a broken rule to the tests' esbuild
// fixtures): no name is left, and no query has a bare width where the rule has a width and a short side.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { CUSTOM_MEDIA, expandMedia } from '../web/src/breakpoints.ts'

const src = path.resolve(import.meta.dirname, '../web/src')
const sheets = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css'))
const lists = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@media([^{;]*)\{/g)].map((m) => m[1]!.split(/,(?![^(]*\))/).map((q) => q.trim()))

test('every stylesheet holds plain queries, no custom media name', () => {
  expect(sheets.length).toBeGreaterThan(50)
  expect(sheets.filter((f) => { const css = fs.readFileSync(path.join(src, f), 'utf8'); return expandMedia(css) !== css })).toEqual([])
})

test("a query with one of a layout's alternatives has all of them, so a phone on its side is a phone", () => {
  const bad: string[] = []
  for (const f of sheets) for (const list of lists(fs.readFileSync(path.join(src, f), 'utf8'))) {
    for (const alternatives of Object.values(CUSTOM_MEDIA)) for (const q of list) {
      const first = alternatives.find((a) => q.includes(a))
      if (!first) continue
      for (const a of alternatives) if (!list.includes(q.replace(first, a))) bad.push(`${f}: ${q} without ${a}`)
    }
    for (const q of list) if (/\((max-width: 767px|min-width: 768px)\)/.test(q) && !Object.values(CUSTOM_MEDIA).flat().some((a) => q.includes(a))) bad.push(`${f}: ${q}`)
  }
  expect(bad).toEqual([])
})

test('what the window is like is asked through fits() (web/src/window-fits.ts), not of a new list each time', () => {
  // The viewer of a page's pictures goes to the page alone, without the app's files.
  const code = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && f !== 'window-fits.ts' && f !== 'kit-viewer.ts')
  expect(code.filter((f) => /matchMedia\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\.matches/.test(fs.readFileSync(path.join(src, f), 'utf8')))).toEqual([])
})
