import { expect, test } from 'vitest'
import { fingerSpeed, navTiming } from '../web/src/nav-motion.ts'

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

test('a slide taken from a flick never sets off faster than the finger', () => {
  for (const v of [0.002, 0.005, 0.01, 0.02]) {
    const { duration, easing } = navTiming(180, 'cubic-bezier(0.25, 0, 0.3, 1)', 0.45, 1, v)
    const [x1, y1] = easing.match(/[\d.]+/g)!.map(Number)
    expect((y1! / x1!) * 0.55 / duration).toBeLessThanOrEqual(v * 1.01)
  }
})
