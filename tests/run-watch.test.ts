// A run whose mark leaves while it goes on is counted in the device's own log, with how long and by whose word; one that ended,
// one that waits for him and the next one are not.
import { beforeEach, expect, test } from 'vitest'
import { perfLog, runLog } from '../web/src/perf.ts'
import { forgetRuns, watchRun } from '../web/src/run-watch.ts'

const works = (clock: number | null, workers = false) => ({ state: 'busy' as const, runStartedAt: clock, activity: { working: true, workers, source: 'agent' as const } })
const rests = (source: 'agent' | 'signals' | 'stale') => ({ state: 'idle' as const, runStartedAt: null, activity: { working: false, workers: false, source } })
const asks = { state: 'waiting' as const, runStartedAt: 1000, activity: { working: false, workers: false, source: 'agent' as const } }

beforeEach(() => { forgetRuns(); Object.assign(runLog, { seen: 0, clockLost: 0, away: {} }) })

test('a run that shows as over and goes on by the same clock was away, by the word that said so', () => {
  watchRun('1', works(1000), 1000)
  watchRun('1', works(1000), 2000)
  watchRun('1', rests('stale'), 40_000)
  watchRun('1', rests('stale'), 41_000)
  watchRun('1', works(1000), 52_000)
  watchRun('1', rests('agent'), 60_000)
  watchRun('1', works(1000), 60_400)
  expect(perfLog().runs).toEqual({ seen: 1, clockLost: 0, away: { stale: { n: 1, ms: 12_000, max: 12_000 }, agent: { n: 1, ms: 400, max: 400 } } })
})

test('one that ended, the next one, one that asks him and a thread that is gone are not', () => {
  watchRun('1', works(1000), 1000)
  watchRun('1', rests('agent'), 5000)
  watchRun('1', works(9000), 9000)
  watchRun('1', asks, 10_000)
  watchRun('1', works(9000), 20_000)
  watchRun('1', undefined)
  watchRun('1', works(9000), 21_000)
  expect(runLog).toEqual({ seen: 3, clockLost: 0, away: {} })
})

test('a run that works on without its time has lost its clock; workers after its end have none', () => {
  watchRun('1', works(1000), 1000)
  watchRun('1', works(null), 2000)
  watchRun('1', works(null), 3000)
  watchRun('2', works(1000), 1000)
  watchRun('2', works(null, true), 2000)
  expect(runLog).toEqual({ seen: 2, clockLost: 1, away: {} })
})
