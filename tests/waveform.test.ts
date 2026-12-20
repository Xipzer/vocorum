// Voice message waveforms as Discord makes and draws them (web/src/waveform.ts).
import { expect, test } from 'vitest'
import { barCount, barHeight, levelByte, liveHeight, phoneBarCount, phoneBarHeight, phoneBars, voiceClock, waveBars, waveformBytes, waveformOf } from '../web/src/waveform.ts'

// A 35.2s voice message recorded in Discord: its waveform bytes, and the bar heights in px that
// Discord's desktop player drew for them (40 bars, 2px wide at a 6px pitch, 236px), measured
// from a screenshot at 100%.
const DISCORD_WAVEFORM =
  'AAAAbyeMoqyvlK+WbcO8r7iwu0h3bKl/bpmQJVqpum2mc6p9XACdfZuWkWR2nH9VValmmqikCWAApomqrqeFpLO+n6a0q5Cyt12piF9eBnOtBLGcgpCrqpSkqIuxmZMJnZxXnJiFoouAslNEaiC4eJ6rk6SIVCxysZ6ytZO6kwAAQJa0qpZlnomMeqOhtLd7i6WeoZeGkmpFjWB/n8BMtLCvogptfUi3sYmena+VjpaymYR4t4KzlZyep3GRommTio95g6WNmI24f6kss36chYuhacCdmHawbJioqGWdhJ+qeWgAm5iGnHqLppstPwC7o76GkG+bpJqFq5KaiSpUPg=='
const DISCORD_HEIGHTS = [6, 16, 18, 12, 12, 12, 14, 12, 12, 16, 16, 14, 10, 16, 14, 14, 12, 14, 12, 14, 12, 14, 16, 14, 14, 12, 14, 14, 16, 14, 14, 14, 14, 14, 14, 12, 14, 12, 14, 10]

test("bars for a width: Discord's 236px holds 40", () => {
  expect(barCount(236)).toBe(40)
  expect([barCount(0), barCount(2), barCount(7), barCount(8)]).toEqual([0, 1, 1, 2])
})

test("a Discord note's bytes draw the heights Discord drew, within its own pixel rounding", () => {
  const bytes = waveformBytes(DISCORD_WAVEFORM)
  expect(bytes).toHaveLength(256)
  const heights = waveBars(bytes, 40).map(barHeight)
  const off = heights.map((h, i) => Math.abs(h - DISCORD_HEIGHTS[i]!))
  expect(Math.max(...off)).toBeLessThan(2)
  expect(off.reduce((a, b) => a + b) / off.length).toBeLessThan(0.75)
  // Not stretched to the loudest: Discord's tallest bar here is 18px of 24.
  expect(Math.max(...heights)).toBeLessThan(19)
})

test('bars average the bytes under them; fewer bytes than bars repeat; none is a low line', () => {
  expect(waveBars([0, 255, 255, 255], 2)).toEqual([0.5, 1])
  expect(waveBars([0, 255], 4)).toEqual([0, 0, 1, 1])
  expect(waveBars([], 3)).toEqual([0.3, 0.3, 0.3])
  expect(waveformBytes('not base64!')).toEqual([])
})

test('silence is a 2px dot and the loudest byte 24px', () => {
  expect([barHeight(0), barHeight(1), barHeight(0.5)]).toEqual([2, 24, 13])
})

test("loudness is Discord's decibel scale, not a share of the loudest", () => {
  expect(levelByte(0)).toBe(0)
  expect(levelByte(10 ** (-80 / 20))).toBe(0)
  expect(levelByte(10 ** (-20 / 20))).toBe(156)
  expect(levelByte(10 ** (-10 / 20))).toBe(186)
  expect(levelByte(1)).toBe(216)
})

const tone = (secs: number, rate: number, amplitude: (t: number) => number) => Float32Array.from({ length: Math.round(secs * rate) }, (_, i) => amplitude(i / rate) * Math.sin((i / rate) * 2 * Math.PI * 220))

test('a recording gets one byte per 100ms, speech-like levels, quiet stretches near zero', () => {
  const rate = 48000
  // One second at -20 dBFS RMS, then one second of near silence, then half a second at -10.
  const samples = tone(2.5, rate, (t) => (t < 1 ? 0.1 : t < 2 ? 0.00001 : 0.316) * Math.SQRT2)
  const bytes = [...waveformOf(samples, rate)]
  expect(bytes).toHaveLength(25)
  expect(bytes.slice(0, 10).every((b) => Math.abs(b - 156) <= 1)).toBe(true)
  expect(bytes.slice(10, 20).every((b) => b === 0)).toBe(true)
  expect(bytes.slice(20).every((b) => Math.abs(b - 186) <= 1)).toBe(true)
})

test('a long recording is averaged down to 256 points', () => {
  const rate = 8000
  const samples = tone(60, rate, (t) => (Math.floor(t) % 2 ? 0.1 : 0.01) * Math.SQRT2)
  const bytes = waveformOf(samples, rate)
  expect(bytes).toHaveLength(256)
  expect(Math.max(...bytes)).toBeLessThanOrEqual(157)
  expect(Math.min(...bytes)).toBeGreaterThanOrEqual(95)
})

test("the clock rounds up as Discord's does", () => {
  expect([voiceClock(35.22), voiceClock(59.5), voiceClock(60), voiceClock(0), voiceClock(4)]).toEqual(['0:36', '1:00', '1:00', '0:00', '0:04'])
})

test('the live strip draws a level as Discord iPhone does: a dot to -45 dBFS, 2 + 17px across to -20 dBFS', () => {
  const at = (dbfs: number) => liveHeight(levelByte(10 ** (dbfs / 20)))
  expect(liveHeight(0)).toBe(2)
  expect(at(-60)).toBe(2)
  expect(at(-45)).toBe(2)
  // Just over the dot's last step (6% of the span): a short bar, not a jump to mid height.
  expect(at(-44)).toBe(2)
  expect(at(-40)).toBeCloseTo(2 + 17 * (15 / 75), 5)
  expect(at(-30)).toBeCloseTo(2 + 17 * (45 / 75), 5)
  expect(at(-20)).toBe(19)
  expect(at(-6)).toBe(19)
  // Never lower for a louder sound.
  for (let b = 1; b < 256; b++) expect(liveHeight(b)).toBeGreaterThanOrEqual(liveHeight(b - 1))
})

test("a sent note on a phone, as Discord's: about 2.1 bars a second, at least 8, each the byte at the start of its share on a fixed scale", () => {
  // Discord's own 3.8s note drew 8 bars.
  expect(phoneBarCount(3.8, 29)).toBe(8)
  expect(phoneBarCount(1, 29)).toBe(8)
  expect(phoneBarCount(10, 29)).toBe(21)
  // A long note, or one whose length is not known: as many as fit.
  expect(phoneBarCount(35.2, 29)).toBe(29)
  expect(phoneBarCount(0, 29)).toBe(29)
  const at = (byte: number) => phoneBarHeight(byte / 255)
  // Discord's heights for these bytes on his iPad (Devices, 20 Dec), in points.
  expect([0, 32, 64, 96, 128, 160, 192, 224, 255].map(at)).toEqual([3, 5, 8, 11, 14, 17, 20, 23, 26])
  for (let b = 1; b < 256; b++) expect(at(b)).toBeGreaterThanOrEqual(at(b - 1))
  // A bar takes the byte at the start of its eighth, not their mean: 40 rising bytes as 8 bars.
  const ramp = Array.from({ length: 40 }, (_, i) => i * 6)
  expect(phoneBars(ramp, 8).map((v) => Math.round(v * 255))).toEqual([0, 30, 60, 90, 120, 150, 180, 210])
  expect(phoneBars([128, 128, 128], 8).map(phoneBarHeight)).toEqual(Array(8).fill(14))
})
