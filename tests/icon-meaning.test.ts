import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../web/src')
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && f !== 'icons.tsx')
const having = (what: RegExp) => files.filter((f) => what.test(readFileSync(path.join(SRC, f), 'utf8'))).sort()

// One icon, one meaning: a new surface takes a drawing of its own, not the nearest one of these.
test('the bolt is Interrupt, and nothing else wears it', () => {
  expect(having(/['"]bolt['"]/)).toEqual(['SendWay.tsx'])
})

test('the server is a machine: a place that is not about a computer does not wear it', () => {
  expect(having(/(icon|name)(=|: )[^\n]*['"]server['"]/)).toEqual(['App.tsx', 'Dashboard.tsx', 'FirstSteps.tsx', 'SecretAsk.tsx', 'TerminalPage.tsx', 'account-actions.ts', 'dock/DockDialogs.tsx'])
})

test('no two names in the set are one drawing', () => {
  const drawn = [...['icons.tsx', '../../src/first-drawing.ts'].map((f) => readFileSync(path.join(SRC, f), 'utf8')).join('\n').matchAll(/^ {2}'?([\w-]+)'?: '([^']+)',?$/gm)].map((m) => [m[1]!, m[2]!] as const)
  expect(drawn.length).toBeGreaterThan(80)
  const names = new Map<string, string[]>()
  for (const [name, d] of drawn) names.set(d, [...(names.get(d) ?? []), name])
  expect([...names.values()].filter((all) => all.length > 1)).toEqual([])
})
