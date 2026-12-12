import { expect, test, vi } from 'vitest'
import { LEASE_MS, ThreadActivity } from '../src/thread-activity.ts'

test('a repeated hello fences the old producer without dropping or extending its last valid snapshot', () => {
  vi.useFakeTimers()
  const changed = vi.fn(), feed = new ThreadActivity(changed)
  try {
    const first = feed.hello('a')
    const threads = [{ id: '10', running: true, workers: false, waiting: false }]
    feed.report('a', { epoch: first, seq: 5, threads })
    vi.advanceTimersByTime(LEASE_MS - 100)
    changed.mockClear()
    const second = feed.hello('a')
    expect(() => feed.report('a', { epoch: first, seq: 6, threads: [] })).toThrow()
    expect(feed.get('a', '10')?.running).toBe(true)
    expect(feed.isStale('a')).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    feed.report('a', { epoch: second, seq: 1, threads })
    expect(changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LEASE_MS - 50)
    feed.hello('a')
    vi.advanceTimersByTime(51)
    expect(feed.isStale('a')).toBe(true)
    feed.forget('a', true)
    expect(feed.isStale('a')).toBe(false)
    const abandoned = feed.hello('b')
    vi.advanceTimersByTime(LEASE_MS + 1)
    expect(feed.isStale('b')).toBe(false)
    expect(() => feed.report('b', { epoch: abandoned, seq: 1, threads })).toThrow()
  } finally { feed.stop(); vi.useRealTimers() }
})

test('renewals are silent, replace only this owner and require a fresh hello after expiry', () => {
  vi.useFakeTimers()
  const changed = vi.fn()
  const feed = new ThreadActivity(changed)
  const a = feed.hello('a'), b = feed.hello('b')
  const threads = [{ id: '10', running: true, workers: false, waiting: false }]
  try {
    feed.report('a', { epoch: a, seq: 1, threads })
    feed.report('b', { epoch: b, seq: 1, threads: [] })
    expect(feed.get('b', '10')?.running).toBe(false)
    expect(feed.get('a', '10')?.running).toBe(true)
    expect(() => feed.report('b', { epoch: a, seq: 2, threads })).toThrow()
    changed.mockClear()
    vi.advanceTimersByTime(LEASE_MS - 1)
    feed.report('a', { epoch: a, seq: 2, threads })
    expect(changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(feed.isStale('b')).toBe(true)
    expect(feed.get('a', '10')?.running).toBe(true)
    vi.advanceTimersByTime(LEASE_MS)
    expect(feed.isStale('a')).toBe(true)
    expect(() => feed.report('a', { epoch: a, seq: 3, threads })).toThrow()
    const epoch = feed.hello('a')
    feed.report('a', { epoch, seq: 1, threads: [] })
    expect(feed.isStale('a')).toBe(false)
    expect(feed.get('a', '10')?.running).toBe(false)
  } finally {
    feed.stop()
    vi.useRealTimers()
  }
})
