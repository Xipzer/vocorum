// When a job is through (src/jobs.ts): from the pace of its own reports, and only once that was seen.
import { expect, test } from 'vitest'
import { timeLeft, watched } from '../src/jobs.ts'

const S = 1000, MIN = 60 * S
type Step = Parameters<typeof watched>[1]
const through = (all: Array<[at: number, value: number, max?: number]>) => all.reduce<Step[]>((steps, [at, value, max = 100]) => watched(steps, { at, value, max }), [])

test('it is known once its pace was watched for a moment, through more than one step', () => {
  expect(timeLeft(through([]))).toBeUndefined()
  expect(timeLeft(through([[0, 0], [40 * S, 10]]))).toBeUndefined()
  expect(timeLeft(through([[0, 0], [10 * S, 10], [20 * S, 20]]))).toBeUndefined()
  expect(timeLeft(through([[0, 0], [20 * S, 10], [40 * S, 20]]))).toBe(160 * S)
  // One that began in the middle goes by what it did since, not by what was there.
  expect(timeLeft(through([[0, 50], [30 * S, 55], [60 * S, 60]]))).toBe(4 * MIN)
  expect(timeLeft(through([[0, 0], [20 * S, 50], [40 * S, 100]]))).toBeUndefined()
})

test('it goes by the last while, and from anew where it went back or got another end', () => {
  const fast = Array.from({ length: 20 }, (_, i): [number, number, number] => [i * MIN, i * 10, 400])
  const slow = Array.from({ length: 20 }, (_, i): [number, number, number] => [(20 + i) * MIN, 200 + i, 400])
  expect(timeLeft(through([...fast, ...slow]))! / MIN).toBeCloseTo(181, 0)
  expect(through([...fast, ...slow]).length).toBeLessThan(14)
  expect(through([[0, 5], [MIN, 9], [2 * MIN, 1]])).toHaveLength(1)
  expect(through([[0, 5], [MIN, 9], [2 * MIN, 10, 400]])).toHaveLength(1)
})

test('far beyond what was watched it is not said; slow steps count although they lie far apart; quick ones do not pile up', () => {
  expect(timeLeft(through([[0, 0, 1e6], [20 * S, 10, 1e6], [40 * S, 20, 1e6]]))).toBeNull()
  expect(timeLeft(through([[0, 0, 5], [15 * MIN, 1, 5], [30 * MIN, 2, 5]]))! / MIN).toBe(45)
  const quick = through(Array.from({ length: 600 }, (_, i): [number, number, number] => [i * 100, i, 1000]))
  expect(quick.length).toBeLessThan(40)
  expect(timeLeft(quick)! / S).toBeCloseTo(40, 0)
})

test('one near the line where it is no longer said does not come and go with its reports', () => {
  const at = (times: number) => through([[0, 0, 2 + 2 * times], [20 * S, 1, 2 + 2 * times], [40 * S, 2, 2 + 2 * times]])
  expect([timeLeft(at(19)), timeLeft(at(25)), timeLeft(at(35))]).toEqual([19 * 40 * S, null, null])
  expect([timeLeft(at(19), true), timeLeft(at(25), true), timeLeft(at(35), true)]).toEqual([19 * 40 * S, 25 * 40 * S, null])
})
