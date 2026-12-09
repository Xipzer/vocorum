// The app's stylesheets load from one list in a stated order (web/src/stylesheets.ts): the base
// in web/src/styles (one numbered file per part, in the order they cascade), then surfaces,
// components and themes. A sheet imported from a component would land in the bundle by the
// accident of module order and could lose every tie to the base; a sheet nobody imports is dead
// weight that reads as live. And no rule may make the browser style or restyle the whole page:
// two have, each costing every surface until it was found (see the last test).

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const under = (folder: string): string[] => fs.readdirSync(path.join(dir, folder), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? under(path.join(folder, e.name)) : [path.join(folder, e.name).split(path.sep).join('/')]))
const files = under('')
const listed = [...fs.readFileSync(path.join(dir, 'stylesheets.ts'), 'utf8').matchAll(/^import\s+'\.\/([\w/-]+\.css)'/gm)].map((m) => m[1]!)

test('every stylesheet under web/src is imported once, from the one list', () => {
  expect([...listed].sort()).toEqual(files.filter((f) => f.endsWith('.css')).sort())
  expect(new Set(listed).size).toBe(listed.length)
  expect(fs.readFileSync(path.join(dir, 'main.tsx'), 'utf8')).toContain("import './stylesheets.ts'")
})

test('no component imports a stylesheet itself', () => {
  const importsCss = (file: string) => /(^|\n)\s*import\s[^\n]*\.css['"]|import\(\s*['"][^'"]+\.css['"]/.test(fs.readFileSync(path.join(dir, file), 'utf8'))
  expect(files.filter((f) => /\.tsx?$/.test(f) && f !== 'stylesheets.ts').filter(importsCss)).toEqual([])
})

test('the base loads first in its numbered order, and the themes last', () => {
  const base = listed.filter((f) => f.startsWith('styles/'))
  expect(base.length).toBeGreaterThan(0)
  // The base is the head of the list: nothing else is imported before or between its files.
  expect(listed.slice(0, base.length)).toEqual(base)
  // Its numbers are the cascade order: 01, 02, 03 and on, with none missing and none twice.
  expect(base.map((f) => Number(/^styles\/(\d\d)-[a-z0-9-]+\.css$/.exec(f)?.[1]))).toEqual(base.map((_, i) => i + 1))
  // The themes are the tail of the list, Dark first: nothing is imported after or between them.
  const themes = listed.filter((f) => f.startsWith('theme-'))
  expect(themes[0]).toBe('theme-discord-dark.css')
  expect(listed.slice(-themes.length)).toEqual(themes)
})

// Rules whose cost is the whole page, whatever they were written for:
// - a selector that begins with ::highlight() gives every element a highlight style to work out,
//   lit or not (settings search, Dec 2026: the main thread a sixth busier, the channel list losing
//   three times the frames when flicked);
// - a selector that ends in a bare tag after a :has() makes the browser restyle every such tag
//   whenever anything under the :has() element changes (the header's search label, Dec 2026:
//   every keystroke restyled every span on the page).
// Name the place: `.settings-layer ::highlight(x)`, `.search-field .search-label`.
test('no rule styles or restyles the whole page', () => {
  const split = (list: string) => {
    const parts: string[] = []
    let depth = 0, from = 0
    for (let i = 0; i < list.length; i++) {
      if (list[i] === '(') depth++
      else if (list[i] === ')') depth--
      else if (list[i] === ',' && depth === 0) { parts.push(list.slice(from, i)); from = i + 1 }
    }
    return [...parts, list.slice(from)].map((x) => x.trim()).filter(Boolean)
  }
  // The compound a selector ends in: what follows its last combinator outside brackets.
  const subject = (selector: string) => {
    let depth = 0, from = 0
    for (let i = 0; i < selector.length; i++) {
      const c = selector[i]!
      if (c === '(' || c === '[') depth++
      else if (c === ')' || c === ']') depth--
      else if (depth === 0 && /[\s>~+]/.test(c)) from = i + 1
    }
    return selector.slice(from)
  }
  const wide: string[] = []
  for (const file of files.filter((f) => f.endsWith('.css'))) {
    const css = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, prelude] of css.matchAll(/([^{}]+)\{/g)) {
      if (prelude!.trim().startsWith('@')) continue
      for (const selector of split(prelude!)) {
        if (/^\*?::highlight\(/.test(selector)) wide.push(`${file}: ${selector}`)
        if (selector.includes(':has(') && /^[a-z][a-z0-9]*(?![\w-])(?!.*[.#[])/.test(subject(selector))) wide.push(`${file}: ${selector}`)
      }
    }
  }
  expect(wide).toEqual([])
})
