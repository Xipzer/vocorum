// The app's stylesheets load from one list in a stated order (web/src/stylesheets.ts): the base
// in web/src/styles (one numbered file per part, in the order they cascade), then surfaces,
// components and themes. A sheet imported from a component would land in the bundle by the
// accident of module order and could lose every tie to the base; a sheet nobody imports is dead
// weight that reads as live.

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

test('the base loads first in its numbered order, and the theme last', () => {
  const base = listed.filter((f) => f.startsWith('styles/'))
  expect(base.length).toBeGreaterThan(0)
  // The base is the head of the list: nothing else is imported before or between its files.
  expect(listed.slice(0, base.length)).toEqual(base)
  // Its numbers are the cascade order: 01, 02, 03 and on, with none missing and none twice.
  expect(base.map((f) => Number(/^styles\/(\d\d)-[a-z0-9-]+\.css$/.exec(f)?.[1]))).toEqual(base.map((_, i) => i + 1))
  expect(listed.at(-1)).toBe('theme-og.css')
})
