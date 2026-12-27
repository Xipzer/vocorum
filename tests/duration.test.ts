import { expect, test } from 'vitest'
import { duration } from '../src/duration.ts'

const S = 1000, M = 60 * S, H = 60 * M, D = 24 * H
test('one way to write a length of time, as the closing line of a run does', () => {
  expect([0, 58 * S, 59.9 * S, M, 2 * M + 4 * S, 59 * M + 59 * S, H, 95 * M + 13 * S, 2 * H, 23 * H + 59 * M, D, 3 * D + 18 * H].map((ms) => duration(ms)))
    .toEqual(['0s', '58s', '59s', '1m', '2m 4s', '59m 59s', '1h', '1h 35m', '2h', '23h 59m', '1d', '3d 18h'])
})
test('without seconds where nobody counts them', () => {
  expect([5 * S, 38 * M + 20 * S, 59.6 * M, 72 * M, 47.6 * H].map((ms) => duration(ms, 'minute'))).toEqual(['1m', '38m', '59m', '1h 12m', '1d 23h'])
})
