// The app's stylesheets load from one list in a stated order (web/src/stylesheets.ts): base,
// surfaces, components, themes. A sheet imported from a component would land in the bundle by
// the accident of module order and could lose every tie to the base sheet.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const imports = (file: string) => [...fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/^import\s+'\.\/([\w-]+\.css)'/gm)].map((m) => m[1]!)

test('every stylesheet is imported once, from the one list, base first and themes last', () => {
  const listed = imports('stylesheets.ts')
  const sheets = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort()
  expect([...listed].sort()).toEqual(sheets)
  expect(new Set(listed).size).toBe(listed.length)
  expect(listed[0]).toBe('styles.css')
  expect(listed.at(-1)).toBe('theme-og.css')

  const elsewhere = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && f !== 'stylesheets.ts').filter((f) => /^import\s+['"][^'"]+\.css['"]/m.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  expect(elsewhere).toEqual([])
  expect(fs.readFileSync(path.join(dir, 'main.tsx'), 'utf8')).toContain("import './stylesheets.ts'")
})
