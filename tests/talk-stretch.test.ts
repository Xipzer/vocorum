// The voice at another pace (src/talk/stretch.ts): shorter, at the same pitch, without clicks or gaps.

import { expect, test } from 'vitest'
import { HOP, Stretch } from '../src/talk/stretch.ts'

// Like a voice: 200 Hz with two overtones and a slow swell.
const voice = (seconds: number) =>
  Float32Array.from({ length: Math.round(seconds * 24_000) }, (_, i) => {
    const t = i / 24_000
    const w = 2 * Math.PI * 200 * t
    return (0.3 * Math.sin(w) + 0.15 * Math.sin(2 * w) + 0.05 * Math.sin(3 * w)) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 3 * t))
  })
const seconds = (x: Float32Array) => x.length / 24_000
const played = (sound: Float32Array, rate: (at: number) => number) => {
  const s = new Stretch()
  const out: number[] = []
  for (let i = 0; i < sound.length; i += 1920) s.push(sound.subarray(i, i + 1920))
  for (let step = s.pull(rate(0)); step; step = s.pull(rate(out.length / 24_000))) out.push(...step)
  out.push(...(s.flush() ?? []))
  return Float32Array.from(out)
}
const biggestStep = (x: Float32Array) => x.reduce((most, v, i) => (i ? Math.max(most, Math.abs(v - x[i - 1]!)) : 0), 0)
const pitch = (x: Float32Array) => {
  let best = 0
  let lag = 0
  for (let l = 60; l < 300; l++) {
    let c = 0
    for (let i = 0; i < 12_000; i++) c += x[i + 4000]! * x[i + 4000 + l]!
    if (c > best * 1.02) [best, lag] = [c, l]
  }
  return 24_000 / lag
}

test('at 1x the same samples; faster is shorter, at the same pitch and without a click', () => {
  const sound = voice(4)
  expect(played(sound, () => 1)).toEqual(sound)
  for (const rate of [1.25, 1.5, 1.75, 2]) {
    const out = played(sound, () => rate)
    expect(Math.abs(seconds(out) - 4 / rate)).toBeLessThan(0.06)
    expect(Math.abs(pitch(out) - 200)).toBeLessThan(4)
    expect(biggestStep(out)).toBeLessThan(biggestStep(sound) * 1.3)
  }
})

test('a change in the middle is heard at once, without a click', () => {
  const sound = voice(6)
  // 1 s at 1.5 and 1 s at 2 take 3.5 s; the other 2.5 s are as they were.
  const out = played(sound, (at) => (at < 1 ? 1.5 : at < 2 ? 2 : 1))
  expect(Math.abs(seconds(out) - 4.5)).toBeLessThan(0.06)
  expect(biggestStep(out)).toBeLessThan(biggestStep(sound) * 1.3)
})

test('the end of a short sound is not lost', () => {
  for (const n of [1, HOP - 1, HOP, HOP + 1, 700]) {
    const sound = voice(1).subarray(0, n)
    const s = new Stretch()
    s.push(sound)
    let got = 0
    for (let step = s.pull(2); step; step = s.pull(2)) got += step.length
    const end = s.flush()
    if (end) expect(end.at(-1)).toBe(sound.at(-1))
    expect(got + (end?.length ?? 0)).toBeLessThanOrEqual(n)
    expect(s.flush()).toBeNull()
  }
})
