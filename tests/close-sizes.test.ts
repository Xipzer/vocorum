// One X for each kind of place: 24 on a window or a viewer (22 in the ring of a server's settings), 18 on a panel or
// dialog, 16 on a row or a note, 14 on a chip. Three had a size of their own.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')

test('an X to close has one of four sizes', () => {
  const odd = fs.readdirSync(dir).filter((f) => f.endsWith('.tsx')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/<Icon name="close" size=\{(\d+)\}/g)]
    .filter((m) => ![24, 22, 18, 16, 14].includes(Number(m[1]))).map((m) => `${f}: ${m[1]}`))
  expect(odd).toEqual([])
})
