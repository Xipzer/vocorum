// A voice message's waveform, made and drawn as Discord's: one byte per ~100ms of the
// recording (at most 256), each the loudness of that stretch on a decibel scale, and in the
// player a run of 2px bars at a 6px pitch whose heights are the bytes averaged into them.
// Measured against Discord: its own notes' bytes follow 216 + 3 per dB of RMS (zero below
// about -72 dBFS, speech near 140 to 190, never normalised to the loudest), a note over 25.6s
// is the mean of its 100ms levels in 256 buckets, and its desktop player draws a bucket's mean
// byte as 2px (a dot, for silence) up to 24px tall.

export const BAR = 2
export const PITCH = 6
export const MIN_HEIGHT = 2
export const MAX_HEIGHT = 24
export const MAX_POINTS = 256
export const LEVEL_SECS = 0.1

export function waveformBytes(base64: string | undefined): number[] {
  try {
    return [...atob(base64 ?? '')].map((c) => c.charCodeAt(0))
  } catch {
    return []
  }
}

export const barCount = (width: number) => Math.max(0, Math.floor((width + PITCH - BAR) / PITCH))

// A sent note on a phone, as Discord iPhone draws one: about 2.1 bars a second of the note (its own
// 3.8s note as 8 bars, his 12 Dec film), at least 8 and at most what fits. A bar is the byte at the
// start of its share of the waveform, not a mean, drawn on a fixed scale: 2pt and 24pt per 256 of
// the byte, in whole points, at least 3pt (0 is 3pt, 128 is 14pt, 255 is 26pt). Measured by Devices
// on 20 Dec from bot notes with made bytes (ramp, steps, constant) on his iPad. The bytes are the
// same as on a computer, whose player is drawn as Discord's desktop (waveBars, barHeight).
export const PHONE_BARS_PER_SEC = 2.1
export const PHONE_MIN_BARS = 8
export const phoneBarCount = (seconds: number, fit: number) =>
  seconds > 0 ? Math.min(fit, Math.max(PHONE_MIN_BARS, Math.round(PHONE_BARS_PER_SEC * seconds))) : fit
export const phoneBarHeight = (value: number) => Math.max(3, Math.round(2 + (24 * Math.round(Math.min(1, Math.max(0, value)) * 255)) / 256))
// Each bar the byte at the start of its share (0..1); none draws an even low line, as waveBars.
export function phoneBars(bytes: ArrayLike<number>, count: number): number[] {
  const n = bytes.length
  if (!n) return Array.from({ length: count }, () => 0.3)
  return Array.from({ length: count }, (_, i) => bytes[Math.floor((i * n) / count)]! / 255)
}

// Each bar is the mean of the bytes under it (0..1). Fewer bytes than bars repeat; none draws
// an even low line.
export function waveBars(bytes: ArrayLike<number>, count: number): number[] {
  const n = bytes.length
  if (!n) return Array.from({ length: count }, () => 0.3)
  return Array.from({ length: count }, (_, i) => {
    const start = Math.min(n - 1, Math.floor((i * n) / count))
    const end = Math.max(start + 1, Math.floor(((i + 1) * n) / count))
    let sum = 0
    for (let j = start; j < end; j++) sum += bytes[j]!
    return sum / (end - start) / 255
  })
}

export const barHeight = (value: number) => MIN_HEIGHT + Math.min(1, Math.max(0, value)) * (MAX_HEIGHT - MIN_HEIGHT)

// The live strip while recording (Composer.tsx Wave), as Discord iPhone draws it: a 2pt dot up to
// -45 dBFS, then 2pt plus 17pt across the 25 dB to -20 dBFS, the rest full. Read from his 12 Dec
// screen film (Discord's speech bars 10 / 17.3 / 18.7pt low / median / high, up to 22pt as one
// enters, in device-pixel steps): fitted to the shape of the heights, the input level of neither
// take being known. A stored note's bytes and its player are not drawn by this.
export const LIVE_FLOOR = 81
export const LIVE_SPAN = 75
export const LIVE_DOT = 2
export const LIVE_RISE = 17
export function liveHeight(byte: number): number {
  const t = Math.min(1, Math.max(0, (byte - LIVE_FLOOR) / LIVE_SPAN))
  return t < 0.06 ? LIVE_DOT : LIVE_DOT + LIVE_RISE * t
}

// The byte for a stretch of sound with this RMS (1 = full scale).
export const levelByte = (rms: number) => (rms > 0 ? Math.min(255, Math.max(0, Math.round(216 + 60 * Math.log10(rms)))) : 0)

// The waveform of a recording: a level for every 100ms, then no more than 256 by averaging.
export function waveformOf(samples: ArrayLike<number>, sampleRate: number): Uint8Array {
  const size = Math.max(1, Math.round(sampleRate * LEVEL_SECS))
  const levels: number[] = []
  for (let start = 0; start < samples.length; start += size) {
    const end = Math.min(samples.length, start + size)
    // A short tail is part of the last level, not a level of its own.
    if (end - start < size / 2 && levels.length) break
    let sum = 0
    for (let i = start; i < end; i++) sum += samples[i]! * samples[i]!
    levels.push(levelByte(Math.sqrt(sum / (end - start))))
  }
  return fewer(levels)
}
/** At most 256 levels, each the mean of those it stands for. */
export const fewer = (levels: number[]) => (levels.length <= MAX_POINTS ? Uint8Array.from(levels) : Uint8Array.from(waveBars(levels, MAX_POINTS), (v) => Math.round(v * 255)))

// Discord's clock: whole seconds, rounded up (a 35.2s note reads 0:36).
export function voiceClock(secs: number) {
  const s = Math.max(0, Math.ceil(secs - 1e-6))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** How fast a voice note or a sound file can play, by the key on its player. */
export const SPEEDS = [1, 1.5, 2]
