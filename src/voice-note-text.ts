// A voice note written out whole. A recogniser leaves sentences out now and then, whole ones and without a sign, mostly
// quiet ones beside loud ones. It says when each word was spoken, so speech with no word on it shows: that part alone is
// asked again, brought to a normal loudness. What stays empty is said in the text, never left out silently.

import { RATE } from './voice-note-sound.ts'

const ASK_AGAIN_S = 1.2 // speech without a word on it; a cough or a door is shorter
const SAY_SO_S = 2
const NORMAL_RMS = 0.06
const MOST_GAIN = 300
const NOTHING_RMS = 0.0004 // -68 dBFS: an empty room, unless something in it rises or is a voice; a recogniser once wrote a sentence there
/** In round brackets: square ones are how a program marks what is not the person's own words. */
export const NOT_HEARD = '(part of this note could not be heard)'

export type Word = { word: string; start: number; end: number }
/** `words`: absent when the recogniser does not say when they were spoken. */
export type Heard = { text: string; words?: Word[] }
export type Ask = (samples: Float32Array) => Promise<Error | Heard>

const seconds = (s: Float32Array, from: number, to: number) => s.subarray(Math.max(0, Math.round(from * RATE)), Math.min(s.length, Math.round(to * RATE)))

function loudness(samples: Float32Array): number {
  let sum = 0
  for (const v of samples) sum += v * v
  return Math.sqrt(sum / Math.max(1, samples.length))
}

function louder(samples: Float32Array): Float32Array {
  const gain = Math.min(MOST_GAIN, NORMAL_RMS / Math.max(1e-6, loudness(samples)))
  return gain > 1 ? samples.map((v) => Math.max(-1, Math.min(1, v * gain))) : samples
}

async function again(part: Float32Array, ask: Ask): Promise<Error | string> {
  const out = await ask(louder(part))
  if (out instanceof Error) return out
  if (out.text) return out.text
  return part.length >= SAY_SO_S * RATE && plainlyVoice(part) ? NOT_HEARD : ''
}

async function piece(samples: Float32Array, level: number, ask: Ask): Promise<Error | string> {
  const out = await ask(samples)
  if (out instanceof Error) return out
  if (!out.text) return someVoice(samples) ? again(samples, ask) : ''
  if (!out.words?.length) return out.text
  // Its own text has the punctuation: it is kept as it is unless something is missing.
  const parts: string[] = []
  let at = 0
  let found = false
  let run: string[] = []
  for (const w of [...out.words, null]) {
    const until = w ? w.start : samples.length / RATE
    const between = seconds(samples, at, until)
    if (until - at >= ASK_AGAIN_S && speechSeconds(between, level) >= ASK_AGAIN_S && someVoice(between)) {
      const text = await again(between, ask)
      if (text instanceof Error) return text
      if (text) { found = true; parts.push(run.join(' '), text); run = [] }
    }
    if (w) { run.push(w.word); at = Math.max(at, w.end) }
  }
  return found ? [...parts, run.join(' ')].filter(Boolean).join(' ') : out.text
}

/** `invents`: this recogniser writes text on silence and noise, so it gets only pieces with speech or a voice in them. */
export async function writeOut(note: Float32Array, ask: Ask, invents = false): Promise<Error | string> {
  const level = speechLevel(note)
  const texts: string[] = []
  for (const part of splitAtPauses(note)) {
    // A whisper has no pitch: what rises above the pauses of the note is asked as well.
    if ((invents || loudness(part) < NOTHING_RMS) && speechSeconds(part, level) < MIN_SPEECH_SECONDS && !someVoice(part)) continue
    const text = await piece(part, level, ask)
    if (text instanceof Error) return text
    if (text && !(text === NOT_HEARD && texts.at(-1) === NOT_HEARD)) texts.push(text)
  }
  return texts.join(' ')
}

// --- cut in pauses

// Cuts long audio into pieces of at most MAX_S, each at the quietest 200 ms of the last
// SEARCH_S before the limit, so a cut falls in a pause and not in a word.
const MAX_S = 30
const SEARCH_S = 12
const CUT_FRAME = 320 // 20 ms
const PAUSE_FRAMES = 10

function splitAtPauses(samples: Float32Array): Float32Array[] {
  const pieces: Float32Array[] = []
  let start = 0
  while (samples.length - start > MAX_S * RATE) {
    const from = start + (MAX_S - SEARCH_S) * RATE
    const energy: number[] = []
    for (let at = from; at + CUT_FRAME <= start + MAX_S * RATE; at += CUT_FRAME) {
      let sum = 0
      for (let i = at; i < at + CUT_FRAME; i++) sum += samples[i]! * samples[i]!
      energy.push(sum)
    }
    let quietest = 0
    let least = Infinity
    for (let f = 0; f + PAUSE_FRAMES <= energy.length; f++) {
      let sum = 0
      for (let k = f; k < f + PAUSE_FRAMES; k++) sum += energy[k]!
      if (sum < least) { least = sum; quietest = f }
    }
    const cut = from + (quietest + PAUSE_FRAMES / 2) * CUT_FRAME
    pieces.push(samples.subarray(start, cut))
    start = cut
  }
  pieces.push(samples.subarray(start))
  return pieces
}

// --- what is speech, by loudness

// 30 ms clearly above the pauses of the WHOLE note: judged by one piece alone, a quiet piece, or one without a pause,
// passed for silence. Steady noise and hum never rise above their own floor.
const LOUD_FRAME = 480 // 30 ms at 16 kHz
const SILENCE_RMS = 0.0002 // about -74 dBFS, under the quietest speech a recogniser still reads
const ABOVE_FLOOR = 3 // about 9.5 dB over the pauses
const MIN_SPEECH_SECONDS = 0.15

function loudnesses(samples: Float32Array): Float64Array {
  const rms = new Float64Array(Math.floor(samples.length / LOUD_FRAME))
  for (let f = 0; f < rms.length; f++) {
    let sum = 0
    for (let i = f * LOUD_FRAME; i < (f + 1) * LOUD_FRAME; i++) sum += samples[i]! * samples[i]!
    rms[f] = Math.sqrt(sum / LOUD_FRAME)
  }
  return rms
}

/** From which loudness on a frame of this note is speech. */
function speechLevel(note: Float32Array): number {
  const rms = loudnesses(note).sort()
  return Math.max(SILENCE_RMS, (rms[Math.floor(rms.length * 0.1)] ?? 0) * ABOVE_FLOOR)
}

function speechSeconds(samples: Float32Array, level = speechLevel(samples)): number {
  let voiced = 0
  for (const value of loudnesses(samples)) if (value > level) voiced++
  return (voiced * LOUD_FRAME) / RATE
}

// --- what is a voice, by pitch

// Is there plainly a voice in this? Loudness cannot tell speech from wind or a passing car; the pitch can. A voice has
// one, between 75 and 350 Hz, that keeps sliding; wind has none, a hum and an instrument hold theirs still.
const PITCH_RATE = 8000
const PITCH_FRAME = 320 // 40 ms
const HOP = 160
const SHORTEST = Math.floor(PITCH_RATE / 350)
const LONGEST = Math.ceil(PITCH_RATE / 75)

/** Period of one frame in samples, 0 without a pitch. */
function period(s: Float32Array, at: number): number {
  const like: number[] = []
  for (let lag = SHORTEST - 1; lag <= LONGEST + 1; lag++) {
    let xy = 0, xx = 0, yy = 0
    for (let i = at; i < at + PITCH_FRAME; i++) { const x = s[i]!, y = s[i + lag]!; xy += x * y; xx += x * x; yy += y * y }
    like.push(xy / Math.sqrt(xx * yy || 1))
  }
  let best = 0
  for (let k = 1; k < like.length - 1; k++) if (like[k]! > like[k - 1]! && like[k]! >= like[k + 1]! && like[k]! > (like[best] ?? 0) + (best ? 0.02 : -1)) best = k
  if (!best || like[best]! < 0.7) return 0
  const a = like[best - 1]!, b = like[best]!, c = like[best + 1]!
  return SHORTEST - 1 + best + (a - c) / (2 * (a - 2 * b + c) || 1)
}

/** Seconds of sliding pitch: a tenth to a half of all speech, nothing in wind, noise, hum and knocks. Some music has it. */
function voiceSeconds(samples: Float32Array): number {
  const s = new Float32Array(samples.length >> 1)
  for (let i = 0; i < s.length; i++) s[i] = (samples[2 * i]! + samples[2 * i + 1]!) / 2
  let frames = 0
  let run: number[] = []
  const close = () => {
    const slid = Math.max(...run) / Math.min(...run)
    if (run.length >= 4 && slid > 1.03) frames += run.length
    run = []
  }
  for (let at = 0; at + PITCH_FRAME + LONGEST + 1 < s.length; at += HOP) {
    const p = period(s, at)
    if (run.length && (!p || Math.abs(p / run.at(-1)! - 1) > 0.08)) close()
    if (p) run.push(p)
  }
  if (run.length) close()
  return (frames * HOP) / PITCH_RATE
}

/** Enough to ask again; from noise without any voice, made louder, a recogniser invents words */
const someVoice = (samples: Float32Array) => voiceSeconds(samples) >= 0.15

const plainlyVoice = (samples: Float32Array) => {
  const s = voiceSeconds(samples)
  return s >= 0.3 && s >= samples.length / RATE / 12
}
