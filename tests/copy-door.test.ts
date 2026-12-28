// Everything that copies words goes through one door (web/src/copy-menu.tsx): Copy Text, the key C, a hold on a row, a selection.
// A place that takes `content` for itself copies nothing of a callout or a table, which have none, and codes for the names in the
// others. Reads the sources: a new such place is named here.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)
const DOOR = ['clipboard.tsx', 'copy-menu.tsx', 'copy-selection.ts', 'copy-words.ts', 'menu-words.ts']
// What writes to the clipboard itself: a picture and its address, the code of a block, a run's number.
const WRITES: Record<string, number> = { 'image-menu.tsx': 2, 'markdown.tsx': 1, 'SlashCommand.tsx': 1 }
// A scheduled message is only what he wrote: it is made of nothing else yet.
const HIS_OWN = 'wordsIn(s.content)'

const lines = readdirSync(src, { recursive: true, encoding: 'utf8' })
  .filter((name) => /\.tsx?$/.test(name) && !DOOR.includes(name) && !/^help[/\\]scenes/.test(name)) // a picture of a menu copies nothing
  .flatMap((name) => readFileSync(new URL(name, src), 'utf8').split('\n').flatMap((line, i) => (/^\s*(?:\/\/|\/?\*)/.test(line) ? [] : [{ name, at: `${name}:${i + 1}`, line: line.replace(/(?:^|\s)\/\/ .*$/, '') }])))
const found = (what: RegExp) => lines.filter(({ line }) => what.test(line.replace(HIS_OWN, ''))).map(({ at, line }) => `${at} ${line.trim().slice(0, 160)}`)

test('Copy Text comes from copyItem or textItem: no menu writes it for itself', () => {
  expect(found(/\bW\.copyText\b|(['"`>])Copy Text(['"`<])/)).toEqual([])
})

test('nothing that is copied or quoted is taken from a message\'s content', () => {
  expect(found(/\b(?:copyText|copySoon|copyWords|justText|wordsIn|textItem|typeIntoBox|writeText|setData)\(.*(?:\.content\b|\bcontent\b\)|\bmessageWords\()/)).toEqual([])
})

test('the clipboard is written in one place, and one listens to the keys of a copy', () => {
  const writes: Record<string, number> = {}
  for (const { name, line } of lines) for (const _ of line.matchAll(/clipboard\??\.write(?:Text)?\(/g)) writes[name] = (writes[name] ?? 0) + 1
  expect(writes).toEqual(WRITES)
  expect(found(/addEventListener\(['"](?:copy|cut)['"]|execCommand\(['"](?:copy|cut)['"]|\bon(?:Copy|Cut)=\{\(?e\b/)).toEqual([])
})
