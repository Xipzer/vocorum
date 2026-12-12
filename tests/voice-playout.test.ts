// One speaker's frames in a call never play on top of each other: a burst of frames that arrive
// faster than real time (a stalled page or link, or an audio clock standing still) is let go past
// a second of waiting audio instead of being started again over what is still queued, and frames
// that arrive at real-time pace play back to back without a gap.
import { expect, test } from 'vitest'
import { newPlayout, playFrame, type PlayoutContext } from '../web/src/playout.ts'

const FRAME = 960 / 48000
const BOUND = 1.0

type Source = { start: number; stop: number; duration: number }

// An audio context whose clock the test moves, recording when each source starts and stops.
function fakeContext() {
  const sources: Source[] = []
  const param = () => ({ value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, cancelScheduledValues() {} })
  const node = () => ({ connect: () => undefined, disconnect: () => undefined })
  const ctx = {
    currentTime: 10,
    createBuffer: (_channels: number, length: number, rate: number) => ({ duration: length / rate, copyToChannel() {} }),
    createGain: () => ({ ...node(), gain: param() }),
    createBufferSource() {
      const record: Source = { start: NaN, stop: Infinity, duration: 0 }
      const source = {
        ...node(),
        buffer: null as { duration: number } | null,
        onended: null,
        start(when: number) {
          record.start = when
          record.duration = source.buffer!.duration
          sources.push(record)
        },
        stop(when: number) {
          record.stop = Math.min(record.stop, when)
        },
      }
      return source
    },
  }
  return { ctx: ctx as unknown as PlayoutContext & { currentTime: number }, sources }
}

// When each source is heard: from its start until it ends or is stopped (a source stopped
// before its start is never heard).
const heard = (sources: Source[]) =>
  sources
    .map((s) => ({ from: s.start, to: Math.min(s.start + s.duration, s.stop) }))
    .filter((s) => s.to > s.from + 1e-9)
    .sort((a, b) => a.from - b.from)

function expectNoOverlap(sources: Source[]) {
  const spans = heard(sources)
  for (let i = 1; i < spans.length; i++) expect(spans[i]!.from, `frame ${i} starts before frame ${i - 1} ends`).toBeGreaterThanOrEqual(spans[i - 1]!.to - 1e-9)
}

const ahead = (sources: Source[], now: number) => Math.max(0, ...heard(sources).map((s) => s.to - now))

function deliver(f: ReturnType<typeof fakeContext>, p: ReturnType<typeof newPlayout>, frames: number) {
  for (let i = 0; i < frames; i++) {
    playFrame(f.ctx, p, {} as AudioNode, new Float32Array(960))
    expect(ahead(f.sources, f.ctx.currentTime)).toBeLessThanOrEqual(BOUND + FRAME + 1e-9)
  }
}

test('a burst of frames at one instant never plays over itself and never waits more than a second', () => {
  const f = fakeContext()
  const p = newPlayout()
  deliver(f, p, 42)
  expectNoOverlap(f.sources)
  // Then the speaker goes on at real-time pace.
  for (let i = 0; i < 30; i++) {
    f.ctx.currentTime += FRAME
    deliver(f, p, 1)
  }
  expectNoOverlap(f.sources)
  // A longer burst than the bound holds.
  deliver(f, p, 120)
  expectNoOverlap(f.sources)
  for (let i = 0; i < 30; i++) {
    f.ctx.currentTime += FRAME
    deliver(f, p, 1)
  }
  expectNoOverlap(f.sources)
})

test('frames arriving at real-time pace play back to back without a gap', () => {
  const f = fakeContext()
  const p = newPlayout()
  for (let i = 0; i < 10; i++) {
    deliver(f, p, 1)
    f.ctx.currentTime += FRAME
  }
  const spans = heard(f.sources)
  expect(spans).toHaveLength(10)
  expect(spans[0]!.from).toBeCloseTo(10 + 0.06, 9)
  for (let i = 1; i < spans.length; i++) expect(spans[i]!.from).toBeCloseTo(spans[i - 1]!.to, 9)
})

test('a frozen audio clock while frames keep arriving still never overlaps one speaker', () => {
  const f = fakeContext()
  const p = newPlayout()
  deliver(f, p, 300)
  expectNoOverlap(f.sources)
  f.ctx.currentTime += 0.5
  deliver(f, p, 100)
  expectNoOverlap(f.sources)
})

test('the frames a burst let go are counted for each speaker', () => {
  const f = fakeContext()
  const p = newPlayout()
  deliver(f, p, 42)
  expect(p.stats).toEqual({ dropped: 0, bursts: 0, largest: expect.closeTo(0.06 + 41 * FRAME, 9), appDropped: 0, appBursts: 0 })
  deliver(f, p, 120 - 42)
  const played = heard(f.sources).length
  expect(p.stats.bursts).toBeGreaterThanOrEqual(1)
  expect(p.stats.dropped).toBeGreaterThan(0)
  // Frames let go never play; the one playing when the bound was hit fades out, so it was heard.
  expect(p.stats.dropped + played).toBe(120)
  expect(p.stats.largest).toBeLessThanOrEqual(BOUND + FRAME + 1e-9)
})
