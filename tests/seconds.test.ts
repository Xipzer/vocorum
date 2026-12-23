import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eachSecond } from '../web/src/seconds.ts'

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
afterEach(() => { vi.useRealTimers() })

test('the time is told as each full second comes, and held up once it is on the second again', () => {
  const from = performance.now() - 2_640, told: number[] = []
  let extra = 0
  const elapsed = () => performance.now() - from + extra
  const stop = eachSecond(elapsed, () => told.push(elapsed()))
  vi.advanceTimersByTime(2_400)
  expect(told.map((ms) => Math.floor(ms / 1000))).toEqual([3, 4, 5])
  for (const ms of told) expect(ms % 1000).toBeLessThan(10)
  // The page was held up for 5.3 s: the timers ran late.
  extra = 5_300
  vi.advanceTimersByTime(2_100)
  expect(told.slice(4).length).toBeGreaterThan(0)
  for (const ms of told.slice(4)) expect(ms % 1000).toBeLessThan(10)
  stop()
  const n = told.length
  vi.advanceTimersByTime(3_000)
  expect(told).toHaveLength(n)
})
