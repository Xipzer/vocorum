// Endless motion goes in steps only on a display faster than 120 Hz (web/src/still.ts). On Apple's screens the system moves it
// alone, and in steps the page itself would have to draw it.

import { expect, test } from 'vitest'
import { fastDisplay, LOOK } from '../web/src/still.ts'

// Gaps between frames of WebKit at 120 Hz, in ms: one second in the Mac app.
const wandering = '8 8 10 7 9 8 7 10 8 9 8 8 8 8 11 6 11 6 8 9 8 8 9 8 8 7 10 8 11 6 8 7 11 7 11 6 8 9 8 8 9 8 8 9 8 8 9 8 9 7 8 8 10 8 10 7 9 7 9 8 8 9 8 8 8 7 11 8 7 10 8 10 6 8 8 9 11 6 8 9 8 8 9 8 8 9 10 6 9 8 10 7 8 8 9 8 8 9 8 8 9 8 8 9 8 8 9 8 8 9 8 7 10 8 8 10 7 8 9 8'.split(' ').map(Number)
const even = (hz: number) => Array<number>(LOOK).fill(1000 / hz)

test('a display of 120 Hz is none faster, wherever the look at its wandering gaps begins', () => {
  for (let from = 0; from + LOOK <= wandering.length; from++) expect(fastDisplay(wandering.slice(from, from + LOOK)), `from gap ${from}`).toBe(false)
})

test.each([[60, false], [120, false], [144, true], [240, true]])('even gaps of %i Hz: faster than 120 is %s', (hz, fast) => {
  expect(fastDisplay(even(hz))).toBe(fast)
})

test('late frames do not make a fast display a slow one', () => {
  expect(fastDisplay(even(144).map((gap, i) => i % 3 ? gap : i ? 2 * gap : 90))).toBe(true)
})
