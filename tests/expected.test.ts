// How long a thing has run and of how long, as every place writes it (web/src/expected.ts), and the end that stands until it is off by a step (src/ends.ts).
import { expect, test } from 'vitest'
import { jobEnds, lastEnds, steadyEnds } from '../src/ends.ts'
import { lasted, ranFor, saysNext } from '../web/src/expected.ts'

const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H
const text = (ms: number, whole?: number) => ranFor(ms, whole).text
const spoken = (ms: number, whole?: number) => ranFor(ms, whole).spoken

test('it says how far it is and of how long, as it begins the whole alone, and from double of it on only what is true', () => {
  const eight = [0, 59 * S, M, 5 * M + 59 * S, 8 * M, 9 * M, 15 * M + 59 * S, 16 * M, 17 * M]
  expect(eight.map((ms) => text(ms, 8 * M))).toEqual(['~8 mins', '~8 mins', '1 / ~8 mins', '5 / ~8 mins', '8 / ~8 mins', '9 / ~8 mins', '15 / ~8 mins', '16 mins', '17 mins'])
  expect([5 * S, 20 * S, 39 * S, 50 * S, 60 * S, 80 * S].map((ms) => text(ms, 40 * S))).toEqual(['~40 secs', '20 / ~40 secs', '30 / ~40 secs', '50 / ~40 secs', '1 min / ~40 secs', '1 min'])
  // A unit both have is said once, at the end.
  expect([30 * S, 35 * M, 61 * M, 2 * H, 4 * H].map((ms) => text(ms, 2 * H))).toEqual(['~2 hrs', '35 mins / ~2 hrs', '1 / ~2 hrs', '2 / ~2 hrs', '4 hrs'])
  expect([5 * H, 30 * H, 2 * D, 3 * D].map((ms) => text(ms, 2 * D))).toEqual(['5 hrs / ~2 days', '30 hrs / ~2 days', '2 / ~2 days', '3 / ~2 days'])
})

test('with no end told it says how long it has run, in the same words', () => {
  expect([-3 * S, 0, 25 * S, M, 4 * M, 59 * M, H, 25 * H, 2 * D, 9 * D].map((ms) => text(ms))).toEqual(['10 secs', '10 secs', '20 secs', '1 min', '4 mins', '59 mins', '1 hr', '25 hrs', '2 days', '9 days'])
  expect(ranFor(4 * M).expected).toBe(false)
  expect([0, -M, NaN].map((whole) => text(4 * M, whole))).toEqual(['4 mins', '4 mins', '4 mins'])
})

test('what is only about known is said the coarser the longer it is', () => {
  const said = [3 * S, 44 * S, 54 * S, 56 * S, 89 * S, 8.4 * M, 9.6 * M, 13 * M, 27 * M, 57 * M, 58 * M, 89 * M, 95 * M, 35.7 * H, 36.5 * H, 3.4 * D]
  expect(said.map((whole) => text(0, whole))).toEqual(['~10 secs', '~40 secs', '~50 secs', '~1 min', '~1 min', '~8 mins', '~10 mins', '~15 mins', '~25 mins', '~55 mins', '~1 hr', '~1 hr', '~2 hrs', '~36 hrs', '~2 days', '~3 days'])
})

test('it is heard in whole words', () => {
  expect([0, 5 * M, 9 * M, 17 * M].map((ms) => spoken(ms, 8 * M))).toEqual(['About 8 minutes expected', 'Running for 5 minutes, about 8 expected', 'Running for 9 minutes, about 8 were expected', 'Running for 17 minutes'])
  expect(spoken(35 * M, 2 * H)).toBe('Running for 35 minutes, about 2 hours expected')
  expect(spoken(70 * S, 50 * S)).toBe('Running for 1 minute, about 50 seconds were expected')
  expect(spoken(H)).toBe('Running for 1 hour')
})

test('a pace that moves a little does not move what is said', () => {
  let ends = steadyEnds({ from: 0, to: 8.4 * M }, null)
  const says = (whole: number) => { ends = steadyEnds({ from: 0, to: whole * M }, ends); return text(0, ends.to) }
  expect([8.4, 8.6, 8.4, 8.9, 7.2, 8.6].map(says)).toEqual(Array(6).fill('~8 mins'))
  expect([9.2, 8.6, 8.1, 7.9].map(says)).toEqual(['~9 mins', '~9 mins', '~9 mins', '~8 mins'])
  // Its steps are the coarser ones above, the finer ones below.
  expect([10.2, 14, 9.4, 8.8].map(says)).toEqual(['~10 mins', '~10 mins', '~10 mins', '~9 mins'])
  expect([26, 21, 29, 31].map(says)).toEqual(['~25 mins', '~25 mins', '~25 mins', '~30 mins'])
  // Another run is another thing.
  expect(steadyEnds({ from: M, to: 9.5 * M }, { from: 0, to: 8 * M })).toEqual({ from: M, to: 9.5 * M })
})

test('a length in a sentence has the same number, in whole words', () => {
  const lengths = [3 * S, 59 * S, M, 20 * M + 59 * S, H, 47 * H, 50 * H]
  expect(lengths.map(lasted)).toEqual(['10 seconds', '50 seconds', '1 minute', '20 minutes', '1 hour', '47 hours', '2 days'])
  for (const ms of lengths) expect(spoken(ms)).toBe(`Running for ${lasted(ms)}`)
})

test('of all that goes on what ends last counts, whole, and of a job card its pace only while it goes on', () => {
  const card = { state: 'running', started_at: 5 * M, ends_at: 9 * M }, said = { from: 0, to: 8 * M }
  expect(lastEnds([null, said, jobEnds(card)])).toEqual({ from: 5 * M, to: 9 * M })
  expect(lastEnds([said, jobEnds({ ...card, ends_at: 7 * M })])).toBe(said)
  expect(lastEnds([said, { from: M, to: 8 * M }])).toBe(said)
  for (const other of [{ ...card, state: 'stalled' }, { ...card, state: 'done' }, { ...card, waiting: true }, { ...card, ends_at: undefined }, undefined]) expect(lastEnds([jobEnds(other)])).toBeNull()
})

test('it is drawn again when it says something else, and not before', () => {
  for (const whole of [undefined, 40 * S, 50 * S, 8 * M, 55 * M, 2 * H, 2 * D]) {
    let ms = -4 * S
    for (let i = 0; i < 200; i++) {
      const next = saysNext(ms, whole)
      expect(next).toBeGreaterThan(ms)
      expect(text(next - 1, whole)).toBe(text(ms, whole))
      ms = next
    }
  }
})
