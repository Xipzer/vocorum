// The app's listeners for a finger, a scroll, a pointer or a wheel go through the stall log's
// listen() and handling() (web/src/perf.ts), which time them while something moves: a pan that
// works on every touch or scroll event is then seen in the motion log, on his devices, without
// anyone remembering to measure the new gesture. A listener added past them is one the log cannot see.

import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const dir = path.resolve(import.meta.dirname, '../web/src')
const sources = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f !== 'perf.ts')
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
const TYPES = 'touchstart|touchmove|touchend|scroll|pointermove|wheel'

test('no touch, scroll, pointermove or wheel listener is added but through listen()', () => {
  const direct = new RegExp(`addEventListener\\(\\s*['"\`](${TYPES})['"\`]`)
  expect(sources.filter((f) => direct.test(read(f)))).toEqual([])
})

test('every handler React is given for them is wrapped in handling()', () => {
  const prop = /\bon(TouchStart|TouchMove|TouchEnd|Scroll|PointerMove|Wheel)(Capture)?=\{(?!handling\()/
  expect(sources.filter((f) => f.endsWith('.tsx') && prop.test(read(f)))).toEqual([])
})
