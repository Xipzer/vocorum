// A component's elements have their class written by React: whenever what it renders into className
// changes, React writes the whole attribute again, and a class added by hand in between (a drawer
// taken by the finger, a chat followed by a swipe) is gone while the finger is still down. A mark a
// component writes by hand is a data- attribute, which React never writes unless it renders it.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const components = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))

test('no component adds, removes or toggles a class by hand', () => {
  const found: string[] = []
  for (const f of components) fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => {
    if (/\bclassList\.(add|remove|toggle|replace)\(/.test(line)) found.push(`${f}:${i + 1}: ${line.trim()}`)
  })
  expect(found).toEqual([])
})
