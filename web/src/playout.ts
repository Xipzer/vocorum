// Playing one speaker's audio as it arrives in 20 ms frames: a small jitter buffer, played back to
// back. Frames can arrive faster than real time (the page or the link stalled, or the audio clock
// stood still while they came), so the queue can run ahead of live. Playout stays continuous: a
// frame is never started over audio still queued for the same speaker. Past a bound of waiting
// audio the queue is let go instead, faded out so it does not click, and play goes on from live.
// Until then nothing but a pause in the frames would shorten it: after one stall, or with an audio
// clock that runs slow, he would hear the speaker late for as long as she goes on. So a queue past
// EASE is worked off in her pauses: every other frame of a silence is left out, never a word.

export type PlayoutContext = Pick<BaseAudioContext, 'currentTime' | 'createBuffer' | 'createBufferSource' | 'createGain'>
// How bursts went for one speaker: frames let go, times the bound was hit, and the most audio
// (in seconds) that waited at once. In the iPhone and iPad app the app holds the socket and lets go
// of audio that arrived late before the page sees it; those frames and bursts are counted apart
// (appDropped, appBursts), so a stall can be told apart: before the page (link or app) or in it.
export type PlayoutStats = { dropped: number; bursts: number; largest: number; appDropped: number; appBursts: number; eased: number }
type Queued = { source: AudioBufferSourceNode; end: number }
/** Sound that begins after nothing was left to play: how long that was, since when it comes, how much came, by how much
 *  it was ahead of the clock at most, all in seconds. */
type Begun = { gap: number; from: number; came: number; ahead: number }
export type Playout = { next: number; deafUntil: number; queued: Queued[]; segment: GainNode | null; stats: PlayoutStats; quiet: number; begun: Begun | null; lost: number }
/** A speaker stood still while his sound was there to be played, for so long (ms): it came `late`, or the device's output
 *  was `stuck`. */
export type Gap = { ms: number; s: 'late' | 'stuck' }

// The jitter lead for a queue that ran dry, the most audio that may wait (a greeting loses little,
// a conversation stays live), and the fade that lets the waiting audio go.
export const LEAD = 0.06
export const BOUND = 1.0
export const FADE = 0.025
export const EASE = 0.2
// A silence: this many frames in a row (60 ms, longer than the stop inside a word) under this peak.
const QUIET_FRAMES = 3
const QUIET = 0.004
// After a cut, what was still on its way of the speech that ended.
const STRAY = 0.06
// How quiet a voice is while he may be speaking over it, how fast it gets there and back, and when it comes back by itself.
export const LOW = 0.25
const DOWN = 0.05
const UP = 0.15
const LOW_AT_MOST = 1.5

export const newPlayout = (): Playout => ({ next: 0, deafUntil: 0, queued: [], segment: null, stats: { dropped: 0, bursts: 0, largest: 0, appDropped: 0, appBursts: 0, eased: 0 }, quiet: 0, begun: null, lost: 0 })

const JUDGED = 0.25
const HEARD_GAP = 100

// Between two sentences nothing comes either, but then the next one comes at the pace of speech. What was held up
// somewhere comes all at once, and as much as came ahead of the clock was missing before.
function gapBefore(p: Playout, now: number, frame: number): Gap | null {
  let told: Gap | null = null
  const dry = p.next > 0 && p.next < now
  if (p.begun && (dry || now - p.begun.from > JUDGED)) {
    const ms = Math.round(Math.min(p.begun.gap, p.begun.ahead + p.lost) * 1000)
    if (ms >= HEARD_GAP) told = { ms, s: 'late' }
    p.begun = null
    p.lost = 0
  }
  if (dry) p.begun = { gap: now - p.next, from: now, came: 0, ahead: 0 }
  // Let go of while there was still something to play: no part of a gap that comes later.
  else if (!p.begun) p.lost = 0
  if (p.begun) {
    p.begun.ahead = Math.max(p.begun.ahead, p.begun.came - (now - p.begun.from))
    p.begun.came += frame
  }
  return told
}

/** Tells of a gap that this frame shows to have been one. */
export function playFrame(ctx: PlayoutContext, p: Playout, out: AudioNode, samples: Float32Array<ArrayBuffer>): Gap | null {
  if (!samples.length) return null
  const now = ctx.currentTime
  if (now < p.deafUntil) return null
  const gap = gapBefore(p, now, samples.length / 48000)
  p.queued = p.queued.filter((q) => q.end > now)
  if (p.next < now) p.next = now + LEAD
  const waiting = p.next - now
  p.stats.largest = Math.max(p.stats.largest, waiting)
  if (waiting > BOUND) {
    const ms = Math.round(waiting * 1000)
    p.stats.bursts++
    p.stats.dropped += 1 + p.queued.filter((q) => q.end - q.source.buffer!.duration >= now).length
    letGo(p, now)
    return gap ?? (p.begun ? null : { ms, s: 'stuck' })
  }
  p.quiet = samples.every((x) => Math.abs(x) < QUIET) ? p.quiet + 1 : 0
  if (waiting > EASE && p.quiet > QUIET_FRAMES && p.quiet % 2 === 0) {
    p.stats.eased++
    return gap
  }
  if (!p.segment) {
    p.segment = ctx.createGain()
    p.segment.connect(out)
  }
  const buffer = ctx.createBuffer(1, samples.length, 48000)
  buffer.copyToChannel(samples, 0)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.connect(p.segment)
  source.start(p.next)
  p.next += buffer.duration
  p.queued.push({ source, end: p.next })
  return gap
}

// The app let go of this many of the speaker's frames in one burst, before they reached the page.
export function droppedInApp(p: Playout, dropped: number) {
  p.stats.appDropped += dropped
  p.stats.appBursts++
  p.lost += dropped * 0.02
}

// Fades out what is playing and stops everything queued once the fade is done; the next frame
// starts right after it, in a fresh segment so the fade does not touch it.
function letGo(p: Playout, now: number) {
  const segment = p.segment
  const end = now + FADE
  if (segment) {
    segment.gain.cancelScheduledValues(now)
    segment.gain.setValueAtTime(1, now)
    segment.gain.linearRampToValueAtTime(0, end)
  }
  const last = p.queued.at(-1)
  for (const q of p.queued) q.source.stop(end)
  if (segment && last) last.source.onended = () => segment.disconnect()
  p.queued = []
  p.segment = null
  p.next = end
}

/** The speaker stopped, and so does what waited here of him. How much that was, in seconds: 0 when nothing sounded. */
export function cutPlayout(ctx: PlayoutContext, p: Playout, gain: AudioParam): number {
  const now = ctx.currentTime
  const waiting = Math.max(0, p.next - now)
  if (waiting) letGo(p, now)
  p.deafUntil = now + STRAY
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(1, now + FADE)
  return waiting
}

/** Quieter while he may be speaking over it, and loud again. */
export function turnDown(ctx: PlayoutContext, gain: AudioParam, low: boolean) {
  const now = ctx.currentTime
  const { value } = gain
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(value, now)
  gain.linearRampToValueAtTime(low ? LOW : 1, now + (low ? DOWN : UP))
  if (!low) return
  gain.setValueAtTime(LOW, now + LOW_AT_MOST)
  gain.linearRampToValueAtTime(1, now + LOW_AT_MOST + UP)
}
