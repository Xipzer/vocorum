import { expect, test, vi } from 'vitest'
import { GONE_MS, QUIET_MS, ThreadActivity } from '../src/thread-activity.ts'

// One limit alone, for the tests that are about the order of reports.
const once = { quiet: GONE_MS, gone: GONE_MS }

test('a repeated hello fences the old producer without dropping or extending its last valid snapshot', () => {
  vi.useFakeTimers()
  const changed = vi.fn(), feed = new ThreadActivity(changed, once)
  try {
    const first = feed.hello('a')
    const threads = [{ id: '10', running: true, workers: false, waiting: false }]
    feed.report('a', { epoch: first, seq: 5, threads })
    vi.advanceTimersByTime(GONE_MS - 100)
    changed.mockClear()
    const second = feed.hello('a')
    expect(() => feed.report('a', { epoch: first, seq: 6, threads: [] })).toThrow()
    expect(feed.get('a', '10')?.running).toBe(true)
    expect(feed.isStale('a')).toBe(false)
    expect(changed).not.toHaveBeenCalled()
    feed.report('a', { epoch: second, seq: 1, threads })
    expect(changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(GONE_MS - 50)
    feed.hello('a')
    vi.advanceTimersByTime(51)
    expect(feed.isStale('a')).toBe(true)
    feed.forget('a', true)
    expect(feed.isStale('a')).toBe(false)
    const abandoned = feed.hello('b')
    vi.advanceTimersByTime(GONE_MS + 1)
    expect(feed.isStale('b')).toBe(false)
    expect(() => feed.report('b', { epoch: abandoned, seq: 1, threads })).toThrow()
  } finally { feed.stop(); vi.useRealTimers() }
})

test('renewals are silent, replace only this owner and require a fresh hello after expiry', () => {
  vi.useFakeTimers()
  const changed = vi.fn()
  const feed = new ThreadActivity(changed, once)
  const a = feed.hello('a'), b = feed.hello('b')
  const threads = [{ id: '10', running: true, workers: false, waiting: false }]
  try {
    feed.report('a', { epoch: a, seq: 1, threads })
    feed.report('b', { epoch: b, seq: 1, threads: [] })
    expect(feed.get('b', '10')?.running).toBe(false)
    expect(feed.get('a', '10')?.running).toBe(true)
    expect(() => feed.report('b', { epoch: a, seq: 2, threads })).toThrow()
    changed.mockClear()
    vi.advanceTimersByTime(GONE_MS - 1)
    feed.report('a', { epoch: a, seq: 2, threads })
    expect(changed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(feed.isStale('b')).toBe(true)
    expect(feed.get('a', '10')?.running).toBe(true)
    vi.advanceTimersByTime(GONE_MS)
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

const works = [{ id: '10', running: true, workers: false, waiting: false, startedAt: 1 }]
/** What a reader is told of a thread that worked: it works, it works and its time stands still, or it is out of reach. */
const told = (feed: ThreadActivity) => feed.lastDid('a', '10') ? 'out of reach' : !feed.get('a', '10')?.running ? 'nothing' : feed.quietAt('a') === undefined ? 'works' : 'works, time held'

for (const how of ['silent', 'cut off'] as const) test(`${how} for 40, 100 and 130 s: its last word stands, its time does not, then it is out of reach`, () => {
  vi.useFakeTimers()
  const changed = vi.fn(), feed = new ThreadActivity(changed)
  try {
    const heard = Date.now()
    feed.report('a', { epoch: feed.hello('a'), seq: 1, threads: works })
    if (how === 'cut off') feed.cut('a')
    changed.mockClear()
    vi.advanceTimersByTime(34_000)
    expect([told(feed), changed.mock.calls.length]).toEqual(['works', 0])
    vi.advanceTimersByTime(6_000)
    expect([told(feed), feed.quietAt('a')]).toEqual(['works, time held', heard + QUIET_MS])
    expect(changed.mock.calls).toEqual([['a', new Set(['10']), false]])
    vi.advanceTimersByTime(60_000)
    expect([told(feed), changed.mock.calls.length]).toEqual(['works, time held', 1])
    vi.advanceTimersByTime(30_000)
    expect([told(feed), feed.isStale('a')]).toEqual(['out of reach', true])
    expect(feed.lastDid('a', '10')).toEqual({ did: 'busy', at: heard })
    // It is back: as it says, at once.
    feed.report('a', { epoch: feed.hello('a'), seq: 1, threads: works })
    expect(told(feed)).toBe('works')
  } finally { feed.stop(); vi.useRealTimers() }
})

test('once its computer is gone, what each agent did last is known and since when: it worked, its shells went on, it had asked', () => {
  vi.useFakeTimers()
  const feed = new ThreadActivity(vi.fn())
  try {
    const at = Date.now(), rests = { running: false, workers: false, waiting: false }
    feed.report('a', { epoch: feed.hello('a'), seq: 1, threads: [
      { id: '10', ...rests, background: 2 }, { id: '11', ...rests, running: true, background: 1 }, { id: '12', ...rests, workers: true }, { id: '13', ...rests, running: true, waiting: true }, { id: '14', ...rests }, { id: '16', ...rests, waiting: true },
    ] })
    vi.advanceTimersByTime(100_000)
    expect([feed.get('a', '10')?.background, feed.lastDid('a', '10')]).toEqual([2, undefined])
    vi.advanceTimersByTime(30_000)
    expect(['10', '11', '12', '13', '14', '15', '16'].map((id) => feed.lastDid('a', id)?.did)).toEqual(['background', 'busy', 'busy', 'waiting', undefined, undefined, 'waiting'])
    expect(feed.lastDid('a', '10')!.at).toBe(at)
  } finally { feed.stop(); vi.useRealTimers() }
})

test('a run whose subagents go on keeps its start where they are not told as background work, and has none where they are', () => {
  const feed = new ThreadActivity(vi.fn()), epoch = feed.hello('a')
  const report = (seq: number, entry: object) => { feed.report('a', { epoch, seq, threads: [{ id: '10', running: false, workers: true, waiting: false, ...entry }] }); return feed.get('a', '10')?.startedAt }
  try {
    expect(report(1, { running: true, startedAt: 7 })).toBe(7)
    expect([report(2, {}), report(3, {})]).toEqual([7, 7])
    expect(report(4, { running: true, startedAt: 9 })).toBe(9)
    expect(report(5, { background: 1 })).toBeUndefined()
    expect(report(6, {})).toBeUndefined()
  } finally { feed.stop() }
})

test('back within the silence: only the time goes on, and a word that nothing runs counts at once', () => {
  vi.useFakeTimers()
  const changed = vi.fn(), feed = new ThreadActivity(changed)
  try {
    feed.report('a', { epoch: feed.hello('a'), seq: 1, threads: works })
    vi.advanceTimersByTime(60_000)
    const epoch = feed.hello('a')
    expect(told(feed)).toBe('works, time held')
    changed.mockClear()
    feed.report('a', { epoch, seq: 1, threads: works })
    expect([told(feed), changed.mock.calls.length]).toEqual(['works', 1])
    feed.report('a', { epoch, seq: 2, threads: [], ended: [{ id: '10', how: 'finished', at: 5 }] })
    expect([told(feed), feed.ended('a', '10')]).toEqual(['nothing', { how: 'finished', at: 5 }])
    vi.advanceTimersByTime(130_000)
    expect([told(feed), feed.isStale('a')]).toEqual(['nothing', true])
  } finally { feed.stop(); vi.useRealTimers() }
})

test('a restart of the hub in the middle of a silence neither shortens nor lengthens it', () => {
  vi.useFakeTimers()
  const before = new ThreadActivity(() => {}), after = new ThreadActivity(() => {}), later = new ThreadActivity(() => {})
  try {
    before.report('a', { epoch: before.hello('a'), seq: 1, threads: works })
    vi.advanceTimersByTime(20_000)
    const left = JSON.parse(JSON.stringify(before.leave()))
    vi.advanceTimersByTime(5_000)
    after.hold(left)
    expect(told(after)).toBe('works')
    vi.advanceTimersByTime(15_000)
    expect(told(after)).toBe('works, time held')
    vi.advanceTimersByTime(79_000)
    expect(told(after)).toBe('works, time held')
    vi.advanceTimersByTime(2_000)
    expect(told(after)).toBe('out of reach')
    // And over one more restart it stays so.
    later.hold(JSON.parse(JSON.stringify(after.leave())))
    expect(told(later)).toBe('out of reach')
    expect(later.lastDid('a', '10')).toEqual(after.lastDid('a', '10'))
  } finally { for (const f of [before, after, later]) f.stop(); vi.useRealTimers() }
})
