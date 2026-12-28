// One of a few, a word each, is one part everywhere: the word in the accent over its line (web/src/PanelTabs.tsx). What takes
// any of several is a grey chip (.filter-chip, services.css). A page that drew its own would look like another app's.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.join(import.meta.dirname, '..', 'web/src')
const files = fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(tsx|css)$/.test(f)).map((name) => ({ name, text: fs.readFileSync(path.join(src, name), 'utf8') }))

test('no box of segments', () => {
  expect(files.filter((f) => /[\w.-]*\bsegment(ed)?\b(?=["'\s{:,[.>])/.test(f.name.endsWith('.css') ? f.text.replace(/\/\*[\s\S]*?\*\//g, '') : [...f.text.matchAll(/className=(?:"[^"]*"|\{`[^`]*`\})/g)].join('\n'))).map((f) => f.name)).toEqual([])
})
test('tabs under a line are drawn by one part', () => {
  expect(files.filter((f) => f.name.endsWith('.tsx') && !['PanelTabs.tsx', 'Outlines.tsx'].includes(f.name) && /className=(?:"|\{`)(?:[^"`]* )?(?:panel-tabs|tab)(?=["` $])/.test(f.text)).map((f) => f.name)).toEqual([])
})
test('a radio group whose choices are words alone is that part', () => {
  // What a choice shows besides its word (a picture, a colour, a mark, a line under it, a row of a list) keeps its own look.
  const words = (t: string) => [...t.matchAll(/role="radio"(?:=>|[^>])*>\s*\{[^<{}]+\}\s*</g)].length
  expect(files.filter((f) => f.name.endsWith('.tsx') && f.name !== 'PanelTabs.tsx' && words(f.text)).map((f) => f.name)).toEqual([])
})
