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

test('how a run ended comes with the report that ends it, stays, and goes with the next run or an end nobody saw', () => {
  const changed = vi.fn(), feed = new ThreadActivity(changed)
  const epoch = feed.hello('desk')
  let seq = 0
  const run = { id: '1', running: true, workers: false, waiting: false }
  const report = (threads: unknown[], ended?: unknown) => { changed.mockClear(); feed.report('desk', { epoch, seq: ++seq, threads, ...(ended !== undefined && { ended }) }) }
  try {
    report([run])
    expect(feed.ended('desk', '1')).toBeUndefined()
    report([], [{ id: '1', how: 'finished', at: 10 }])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(feed.ended('desk', '1')).toEqual({ how: 'finished', at: 10 })
    // Told again: no news. No longer told: still true.
    report([], [{ id: '1', how: 'finished', at: 10 }])
    expect(changed).not.toHaveBeenCalled()
    report([])
    expect(feed.ended('desk', '1')).toEqual({ how: 'finished', at: 10 })
    // The next run ends without a word: never the tick of the one before.
    report([run], [{ id: '1', how: 'finished', at: 10 }])
    expect(feed.ended('desk', '1')).toBeUndefined()
    report([])
    expect(feed.ended('desk', '1')).toBeUndefined()
    // Two runs between two reports.
    report([], [{ id: '1', how: 'finished', at: 20 }])
    report([], [{ id: '1', how: 'stopped', at: 30 }])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(feed.ended('desk', '1')).toEqual({ how: 'stopped', at: 30 })
    // Its workers still go on: the run itself has ended.
    report([{ ...run, running: false, workers: true }], [{ id: '1', how: 'finished', at: 40 }])
    expect(feed.ended('desk', '1')).toEqual({ how: 'finished', at: 40 })
    // Nonsense, and words of a later bot: ignored, and the rest of the report counts.
    report([{ ...run, id: '2' }], [{ id: '3', how: 'exploded', at: 1 }, null, { id: 'x', how: 'failed', at: 1 }, { id: '4', how: 'failed', at: 0 }])
    expect(feed.get('desk', '2')?.running).toBe(true)
    expect([feed.ended('desk', '3'), feed.ended('desk', '4')]).toEqual([undefined, undefined])
    report([], 'no list')
    feed.forget('desk')
    expect(feed.ended('desk', '1')).toBeUndefined()
  } finally { feed.stop() }
})
