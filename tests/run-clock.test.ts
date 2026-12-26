import { expect, test, vi } from 'vitest'
import { elapsedRun, forgetRunClocks, sampledEnds, sampleRun } from '../web/src/run-clock.ts'

test('clock survives navigation and device wall-clock skew, but never guesses a missing start or continues offline', () => {
  const mono = vi.spyOn(performance, 'now').mockReturnValue(200)
  const wall = vi.spyOn(Date, 'now').mockReturnValue(1_900_000_000_000)
  const time = 1_800_000_000_000
  try {
    const original = sampleRun({ runStartedAt: time }, time + 71_000)
    const other = sampleRun({ runStartedAt: null }, time + 72_000)
    wall.mockReturnValue(1_600_000_000_000)
    mono.mockReturnValue(2200)
    expect(elapsedRun(other)).toBeNull()
    expect(elapsedRun(original)).toBe(73_000)
    forgetRunClocks()
    expect(elapsedRun(original)).toBeNull()
    expect(elapsedRun(sampleRun({ ...original }, undefined))).toBeNull()
    expect(elapsedRun(sampleRun({ ...original }, time - 1))).toBeNull()
    expect(elapsedRun(sampleRun({ ...original }, time + 86_000))).toBe(86_000)
  } finally {
    forgetRunClocks()
    vi.restoreAllMocks()
  }
})

test('the time of a run stands still where its silent computer was last sure of it, and goes on when that one speaks', () => {
  vi.useFakeTimers()
  try {
    const held = sampleRun({ runStartedAt: 1_000, activity: { quietAt: 61_000 } }, 65_000)
    vi.advanceTimersByTime(30_000)
    expect(elapsedRun(held)).toBe(60_000)
    const back = sampleRun({ runStartedAt: 1_000, activity: {} }, 95_000)
    vi.advanceTimersByTime(1_000)
    expect(elapsedRun(back)).toBe(95_000)
  } finally { vi.useRealTimers() }
})

test('how long background work takes is read from its computer\'s own two times, and how far it is never falls back, whatever that computer\'s clock says', () => {
  const MIN = 60_000, hub = 1_800_000_000_000
  // By how much its computer's clock is ahead of the hub's.
  for (const [ahead, first] of [[0, 0], [5 * MIN, 0], [-2 * MIN, 2]] as const) {
    vi.useFakeTimers({ now: 1_700_000_000_000 })
    try {
      const at = () => hub + Date.now() - 1_700_000_000_000
      const told = { runStartedAt: null, activity: { endsFrom: hub + ahead, endsAt: hub + ahead + 8 * MIN } }
      const far = (s: object) => { const ends = sampledEnds(s)!; return [(Date.now() - ends.from) / MIN, (ends.to - ends.from) / MIN] }
      const one = sampleRun({ ...told }, at())
      expect(far(one)).toEqual([first, 8])
      vi.advanceTimersByTime(3 * MIN)
      // The same said again, a moment later on its way.
      const two = sampleRun({ ...told }, at() - 400, one)
      expect(far(two)).toEqual([first + 3, 8])
      expect(sampledEnds(two)).toBe(sampledEnds(one))
      // Read afresh, by a device that did not see it begin.
      expect(far(sampleRun({ ...told }, at()))).toEqual([Math.max(0, 3 - ahead / MIN), 8])
      // Something else ends last now.
      expect(far(sampleRun({ activity: { endsFrom: at() + ahead - MIN, endsAt: at() + ahead + 20 * MIN } }, at(), two))).toEqual([Math.max(0, 1 - ahead / MIN), 21])
      expect(sampledEnds(sampleRun({ activity: { endsAt: at() + MIN } }, at(), two))).toBeUndefined()
      expect(sampledEnds(sampleRun({ ...told }, undefined, two))).toBeUndefined()
    } finally {
      vi.useRealTimers()
      forgetRunClocks()
    }
  }
})
