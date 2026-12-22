import { expect, test } from 'vitest'
import { fingerSpeed } from '../web/src/finger-speed.ts'
import { navTiming } from '../web/src/nav-motion.ts'

test('a flick read after a pause in the touch events is the finger\'s speed, not a spike (item 40b)', () => {
  // 2.5 px per ms, as the iPhone harness's flick; WebKit hands moves on in bursts, and the last
  // of a burst a few ms after the one before it, a few px on (coalesced): 0, 10, 20, then 90, 93.
  const f = fingerSpeed()
  f.start(0, 0)
  for (const t of [10, 20, 90, 93]) f.add(2.5 * t + (t === 93 ? 8 : 0), t)
  const v = f.at(94)
  expect(v).toBeGreaterThan(2)
  expect(v).toBeLessThan(3.5)
})

// His median flick on the phone: 101 px in 79 ms (the feel log), a move each frame of a 120 Hz screen.
const flick = (from = 0) => Array.from({ length: 10 }, (_, i) => [Math.round((101 * (i + 1)) / 10), from + Math.round((79 * (i + 1)) / 10)] as const)
const read = (moves: ReadonlyArray<readonly [number, number]>, lift: number) => {
  const f = fingerSpeed()
  f.start(0, 0)
  for (const [at, t] of moves) f.add(at, t)
  return f.at(lift)
}

test('a flick is one whatever its last move says', () => {
  // Rolling off the glass, the finger's last moves go nowhere, or a little back.
  expect(read([...flick(), [101, 87]], 92)).toBeGreaterThan(0.9)
  expect(read([...flick(), [99, 87]], 92)).toBeGreaterThan(0.9)
  // The last two moves with the same whole ms on them.
  expect(read([...flick().slice(0, 9), [101, 71]], 80)).toBeGreaterThan(0.9)
})

test('a finger that rested before it flicked is read by its flick', () => {
  expect(read(flick(400), 484)).toBeGreaterThan(1)
  expect(read([...flick(), ...flick(500).map(([at, t]) => [at + 101, t] as const)], 584)).toBeGreaterThan(1)
})

test('one late move on a busy page is no flick, and a finger at rest throws nothing', () => {
  // 100 px over 200 ms, handed on as one move, or as one and another a few ms on.
  expect(read([[100, 200]], 205)).toBeLessThan(0.55)
  expect(read([[100, 200], [104, 203]], 208)).toBeLessThan(0.55)
  expect(read(flick(), 200)).toBe(0)
})

test('a slide taken from a flick never sets off faster than the finger', () => {
  for (const v of [0.002, 0.005, 0.01, 0.02]) {
    const { duration, easing } = navTiming(180, 'cubic-bezier(0.25, 0, 0.3, 1)', 0.45, 1, v)
    const [x1, y1] = easing.match(/[\d.]+/g)!.map(Number)
    expect((y1! / x1!) * 0.55 / duration).toBeLessThanOrEqual(v * 1.01)
  }
})
