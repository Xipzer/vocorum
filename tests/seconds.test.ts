import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eachSecond, every } from '../web/src/seconds.ts'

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

test('all that ask for the same time are told by one timer, not while the page is hidden, and at once as it is seen again', () => {
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  const page = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', page)
  const see = (seen: boolean) => { page.hidden = !seen; page.dispatchEvent(new Event('visibilitychange')) }
  try {
    const told: string[] = []
    const offs = ['a', 'b'].map((name) => every(30_000, () => told.push(name)))
    offs.push(eachSecond(() => performance.now(), () => told.push('second')))
    expect(vi.getTimerCount()).toBe(2)
    vi.advanceTimersByTime(30_000)
    expect(told.filter((x) => x !== 'second')).toEqual(['a', 'b'])
    see(false)
    expect(vi.getTimerCount()).toBe(0)
    told.length = 0
    see(true)
    expect(told.toSorted()).toEqual(['a', 'b', 'second'])
    expect(vi.getTimerCount()).toBe(2)
    for (const off of offs) off()
    expect(vi.getTimerCount()).toBe(0)
    see(false)
    see(true)
    expect(told).toHaveLength(3)
  } finally { vi.unstubAllGlobals() }
})
