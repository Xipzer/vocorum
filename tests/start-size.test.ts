// What every start reads and runs before its first picture: the whole program, but for the parts that only a press opens
// (web/src/parts.ts). One plain import of such a part puts all of it back, and nothing else would say so.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const src = path.resolve(import.meta.dirname, '../web/src')
const parts = [...fs.readFileSync(path.join(src, 'parts.ts'), 'utf8').matchAll(/import\('([^']+)'\)/g)].map((m) => path.join(src, m[1]!))
/** The files one takes in as it is read: not its types, and not what it asks for later. */
function takes(file: string) {
  const text = fs.readFileSync(file, 'utf8').replace(/^export const .*\bimport\(.*$/gm, '')
  return [...text.matchAll(/^(?:import|export)\s+(?!type\b)([^'"]*?)(?:\bfrom\s+)?['"](\.[^'"]+\.tsx?)['"]/gm)]
    .filter((m) => { const names = /^\{(.*)\}\s*$/s.exec(m[1]!.trim()); return !names || names[1]!.split(',').some((name) => name.trim() && !name.trim().startsWith('type ')) })
    .map((m) => path.resolve(path.dirname(file), m[2]!)).filter((f) => fs.existsSync(f))
}

test('no part of the app that only a press opens is in the start', () => {
  const by = new Map<string, string>(), next = [path.join(src, 'main.tsx')]
  for (const file of next) for (const taken of takes(file)) if (!by.has(taken)) { by.set(taken, file); next.push(taken) }
  // Read right: far more than these are in it.
  expect(by.size).toBeGreaterThan(300)
  expect(parts.length).toBeGreaterThan(20)
  const name = (file: string) => path.relative(src, file)
  expect([...new Set(parts)].filter((file) => by.has(file)).map((file) => `${name(file)} is imported by ${name(by.get(file)!)}: import it from parts.ts, or take what is needed of it into a file of its own`)).toEqual([])
})

// A phone of some years reads a megabyte of it in a third of a second, his own in a twentieth. More than this: what the first picture
// does not need goes to parts.ts.
const MOST_KB = 2800
test('the program of a start stays small', () => {
  const dist = path.resolve(src, '../dist/assets')
  if (!fs.existsSync(dist)) return
  const page = fs.readFileSync(path.join(dist, '../index.html'), 'utf8'), entry = /src="\/(assets\/index-[\w-]+\.js)"/.exec(page)![1]!
  expect(fs.statSync(path.join(dist, '..', entry)).size / 1000, 'KB').toBeLessThan(MOST_KB)
})
