// One speaker's frames in a call never play on top of each other: a burst of frames that arrive
// faster than real time (a stalled page or link, or an audio clock standing still) is let go past
// a second of waiting audio instead of being started again over what is still queued, and frames
// that arrive at real-time pace play back to back without a gap.
import { expect, test } from 'vitest'
import { cutPlayout, droppedInApp, EASE, FADE, LOW, newPlayout, playFrame, turnDown, type PlayoutContext } from '../web/src/playout.ts'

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

const SOUND = new Float32Array(960).fill(0.1), SILENCE = new Float32Array(960)
function deliver(f: ReturnType<typeof fakeContext>, p: ReturnType<typeof newPlayout>, frames: number, samples = SOUND) {
  for (let i = 0; i < frames; i++) {
    playFrame(f.ctx, p, {} as AudioNode, samples)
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
  expect(p.stats).toEqual({ dropped: 0, bursts: 0, largest: expect.closeTo(0.06 + 41 * FRAME, 9), appDropped: 0, appBursts: 0, eased: 0 })
  deliver(f, p, 120 - 42)
  const played = heard(f.sources).length
  expect(p.stats.bursts).toBeGreaterThanOrEqual(1)
  expect(p.stats.dropped).toBeGreaterThan(0)
  // Frames let go never play; the one playing when the bound was hit fades out, so it was heard.
  expect(p.stats.dropped + played).toBe(120)
  expect(p.stats.largest).toBeLessThanOrEqual(BOUND + FRAME + 1e-9)
})

// Speech as it comes: words of 0.6 s with a pause of 0.3 s after each. `clock` is how far the audio
// clock moves for each 20 ms the speaker sends.
function talk(f: ReturnType<typeof fakeContext>, p: ReturnType<typeof newPlayout>, seconds: number, clock = FRAME) {
  let late = 0, sound = 0
  for (let i = 0; i < seconds / FRAME; i++) {
    const quiet = i % 45 >= 30
    if (!quiet) sound++
    deliver(f, p, 1, quiet ? SILENCE : SOUND)
    f.ctx.currentTime += clock
    late = ahead(f.sources, f.ctx.currentTime)
  }
  return { late, sound }
}

test('a long talk on an audio clock that runs 3% slow is worked off in the pauses, and no word is let go', () => {
  const f = fakeContext()
  const p = newPlayout()
  const { late } = talk(f, p, 120, FRAME * 0.97)
  expect(late).toBeLessThan(EASE + 0.1)
  expect(p.stats.largest).toBeLessThan(EASE + 0.1)
  expect(p.stats).toMatchObject({ dropped: 0, bursts: 0 })
  expect(p.stats.eased).toBeGreaterThan(0)
  expectNoOverlap(f.sources)
})

test('after a stall he is near live again within a few pauses, in place of late to the end', () => {
  const f = fakeContext()
  const p = newPlayout()
  talk(f, p, 2)
  f.ctx.currentTime += 0.7 // the link stood still, then all of it comes at once
  deliver(f, p, 35)
  expect(ahead(f.sources, f.ctx.currentTime)).toBeGreaterThan(0.7)
  expect(talk(f, p, 6).late).toBeLessThan(EASE + 0.1)
  expect(p.stats).toMatchObject({ dropped: 0, bursts: 0 })
})

test('with a small queue her pauses are left whole, and a stop inside a word always is', () => {
  const f = fakeContext()
  const p = newPlayout()
  talk(f, p, 60)
  expect(p.stats.eased).toBe(0)
  deliver(f, p, 20)
  for (let i = 0; i < 20; i++) { deliver(f, p, 3, SILENCE); deliver(f, p, 5); f.ctx.currentTime += 8 * FRAME }
  expect(p.stats.eased).toBe(0)
})

// What the volume is set to do: [what, to, when].
function volume(value = 1) {
  const told: Array<[string, number, number]> = []
  const gain = { value, cancelScheduledValues: () => void (told.length = 0), setValueAtTime: (to: number, at: number) => told.push(['set', to, at]), linearRampToValueAtTime: (to: number, at: number) => told.push(['ramp', to, at]) }
  return { told, gain: gain as unknown as AudioParam }
}

test('he speaks over a voice: what waited here of it is let go at once, and the next answer is whole', () => {
  const f = fakeContext()
  const p = newPlayout()
  deliver(f, p, 45)
  f.ctx.currentTime += 0.1
  const { gain, told } = volume(LOW)
  const cutAt = f.ctx.currentTime
  expect(cutPlayout(f.ctx, p, gain)).toBeCloseTo(0.06 + 45 * FRAME - 0.1, 9)
  expect(ahead(f.sources, cutAt)).toBeLessThanOrEqual(FADE + 1e-9)
  expect(told).toEqual([['set', 1, cutAt + FADE]])
  // It is no burst that went wrong.
  expect(p.stats).toMatchObject({ dropped: 0, bursts: 0 })
  // The last packet of it was still on its way.
  f.ctx.currentTime += 0.03
  const before = f.sources.length
  deliver(f, p, 1)
  expect(f.sources).toHaveLength(before)
  f.ctx.currentTime += 2
  deliver(f, p, 10)
  expect(f.sources).toHaveLength(before + 10)
  expectNoOverlap(f.sources)
  // Nothing sounded: nothing was cut.
  f.ctx.currentTime += 2
  expect(cutPlayout(f.ctx, p, gain)).toBe(0)
})

test('a voice turned down comes back when told, and by itself when nothing more is told', () => {
  const f = fakeContext()
  const { gain, told } = volume()
  turnDown(f.ctx, gain, true)
  expect(told[1]).toEqual(['ramp', LOW, expect.closeTo(10.05, 9)])
  expect(told.at(-1)).toEqual(['ramp', 1, expect.closeTo(11.65, 9)])
  turnDown(f.ctx, gain, false)
  expect(told).toEqual([['set', 1, 10], ['ramp', 1, expect.closeTo(10.15, 9)]])
})

test('a voice that stood still is told, for how long and why; a pause of the speaker is not', () => {
  const run = () => {
    const f = fakeContext(), p = newPlayout()
    const told: unknown[] = []
    const now = (frames: number) => { for (let i = 0; i < frames; i++) { const gap = playFrame(f.ctx, p, {} as AudioNode, SOUND); if (gap) told.push(gap) } }
    const speak = (frames: number) => { for (let i = 0; i < frames; i++) { f.ctx.currentTime += FRAME; now(1) } }
    return { f, p, told, now, speak }
  }
  // Two sentences with 1.5 s between them, and frames that come a little unevenly.
  const even = run()
  even.speak(50)
  even.f.ctx.currentTime += 1.5
  even.speak(20)
  even.f.ctx.currentTime += 0.05
  even.now(3)
  even.speak(50)
  expect(even.told).toEqual([])

  // Nothing reaches the page for 0.8 s; then all of it at once.
  const held = run()
  held.speak(50)
  held.f.ctx.currentTime += 0.8
  held.now(40)
  held.speak(50)
  expect(held.told).toHaveLength(1)
  expect(held.told[0]).toMatchObject({ s: 'late' })
  expect((held.told[0] as { ms: number }).ms).toBeGreaterThan(680)
  expect((held.told[0] as { ms: number }).ms).toBeLessThan(820)

  // For 3 s, of which the app let go of what was too old.
  const app = run()
  app.speak(50)
  app.f.ctx.currentTime += 3
  droppedInApp(app.p, 100)
  app.now(50)
  app.speak(50)
  expect(app.told).toHaveLength(1)
  expect((app.told[0] as { ms: number }).ms).toBeGreaterThan(2800)

  // The app let go of some while there was still sound to play: the pause after it is the speaker's.
  const earlier = run()
  earlier.speak(50)
  droppedInApp(earlier.p, 100)
  earlier.speak(50)
  earlier.f.ctx.currentTime += 1.5
  earlier.speak(50)
  expect(earlier.told).toEqual([])

  // The sound comes, and the device's clock does not move.
  const stuck = run()
  stuck.speak(50)
  stuck.now(60)
  expect(stuck.told).toEqual([{ ms: expect.any(Number), s: 'stuck' }])
})
