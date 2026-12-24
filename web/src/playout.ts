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
export type Playout = { next: number; queued: Queued[]; segment: GainNode | null; stats: PlayoutStats; quiet: number }

// The jitter lead for a queue that ran dry, the most audio that may wait (a greeting loses little,
// a conversation stays live), and the fade that lets the waiting audio go.
export const LEAD = 0.06
export const BOUND = 1.0
export const FADE = 0.025
export const EASE = 0.2
// A silence: this many frames in a row (60 ms, longer than the stop inside a word) under this peak.
const QUIET_FRAMES = 3
const QUIET = 0.004

export const newPlayout = (): Playout => ({ next: 0, queued: [], segment: null, stats: { dropped: 0, bursts: 0, largest: 0, appDropped: 0, appBursts: 0, eased: 0 }, quiet: 0 })

export function playFrame(ctx: PlayoutContext, p: Playout, out: AudioNode, samples: Float32Array<ArrayBuffer>) {
  if (!samples.length) return
  const now = ctx.currentTime
  p.queued = p.queued.filter((q) => q.end > now)
  if (p.next < now) p.next = now + LEAD
  const waiting = p.next - now
  p.stats.largest = Math.max(p.stats.largest, waiting)
  if (waiting > BOUND) {
    letGo(p, now)
    p.stats.dropped++
    return
  }
  p.quiet = samples.every((x) => Math.abs(x) < QUIET) ? p.quiet + 1 : 0
  if (waiting > EASE && p.quiet > QUIET_FRAMES && p.quiet % 2 === 0) {
    p.stats.eased++
    return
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
}

// The app let go of this many of the speaker's frames in one burst, before they reached the page.
export function droppedInApp(p: Playout, dropped: number) {
  p.stats.appDropped += dropped
  p.stats.appBursts++
}

// Fades out what is playing and stops everything queued once the fade is done; the next frame
// starts right after it, in a fresh segment so the fade does not touch it.
function letGo(p: Playout, now: number) {
  const segment = p.segment
  const end = now + FADE
  p.stats.bursts++
  p.stats.dropped += p.queued.filter((q) => q.end - q.source.buffer!.duration >= now).length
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
