// The app goes to a page of its own through one function (web/src/layers.ts goTo), which waits for a
// step the Back stack has on its way through history. A hash written anywhere else is pushed on the
// entry such a step is leaving and goes with it: the row tapped in a drawer closed the drawer and
// went nowhere. So no other source file writes location.hash.
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const src = new URL('../web/src/', import.meta.url)

test('only layers.ts goTo writes location.hash', () => {
  const found: string[] = []
  for (const name of readdirSync(src)) {
    if (!/\.tsx?$/.test(name) || name === 'layers.ts') continue
    readFileSync(new URL(name, src), 'utf8').split('\n').forEach((line, i) => {
      if (/\blocation\.hash\s*=(?!=)/.test(line)) found.push(`${name}:${i + 1}`)
    })
  }
  expect(found).toEqual([])
  expect(readFileSync(new URL('layers.ts', src), 'utf8').match(/\blocation\.hash\s*=(?!=)/g)).toHaveLength(1)
})
