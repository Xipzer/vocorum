// Has he finished? The end of one person's turn, from the sound alone. Silero VAD finds the pause; after
// 200 ms of silence Smart Turn scores whether the turn sounds finished, once more where it does not, and the
// highest score is held for the rest of the pause. A long pause raises it to 1 by itself, so a turn that sounds unfinished
// still ends: later where it clearly does, as he is thinking.

import { onnx, openModel, type Model } from './libs.ts'
import { mel } from './mel.ts'

export const RATE = 16_000
/** The step of the hearing: 80 ms. */
export const FRAME = 1280
const FRAME_S = FRAME / RATE
// A pause is scored after this much silence, and once more where it did not sound finished: of 218 sentences read aloud every
// third waited the ramp out with one look, every fifth with two. A look in between ends more pauses of 1.5 s too soon.
const LOOKS_S = [0.2, 1]
const SOUNDS_FINISHED = 0.7
/** Silence after which the last word cannot grow any more. */
export const LAST_WORD_S = 0.24
const RAMP_S = [1, 2.5] as const
// Of people in meetings who stopped in the middle of a thought, two in three score below this; of those who had finished, one in fourteen.
const SOUNDS_OPEN = 0.1
const THINKS_RAMP_S = [2.5, 3.9] as const
/** Well after a pause has raised the score by itself: forgotten sooner, the turn would never end. */
export const NEW_TURN_AFTER_S = 4
const HEARD_S = 8
const KEPT_FRAMES = 30 / FRAME_S

export type TurnModels = { vad: Model; finished(sound: Float32Array): Promise<number> }

export async function turnModels(files: { vad: string; turn: string }): Promise<TurnModels> {
  const [vad, turn] = await Promise.all([openModel(files.vad, 1), openModel(files.turn, 2)])
  const finished = async (sound: Float32Array) => {
    const { Tensor } = onnx()
    const out = await turn.run({ input_features: new Tensor('float32', features(sound), [1, MELS, HEARD_S * 100]) })
    return Object.values(out)[0]!.data[0] as number
  }
  await finished(new Float32Array(RATE)) // the first run is the slow one
  return { vad, finished }
}

// --- Whisper's log mel features of the last 8 s. What is shorter has the silence before it, as the model learned it: with
// the silence after it, every fourth pause in the middle of a sentence passed for its end.

const MELS = 80
const WINDOW = 400
const HOP = 160
const BINS = WINDOW / 2 + 1

const bands = mel(MELS, WINDOW, RATE)
const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW))
const cos = Float64Array.from({ length: WINDOW }, (_, i) => Math.cos((2 * Math.PI * i) / WINDOW))
const sin = Float64Array.from({ length: WINDOW }, (_, i) => Math.sin((2 * Math.PI * i) / WINDOW))

// The power spectrum of 400 real samples, as 16 transforms of 25 put together.
const [ROWS, COLS] = [16, 25]
const re = new Float64Array(WINDOW)
const im = new Float64Array(WINDOW)
function power(x: Float64Array, out: Float64Array) {
  for (let r = 0; r < ROWS; r++) {
    for (let k = 0; k < COLS; k++) {
      let a = 0
      let b = 0
      for (let c = 0; c < COLS; c++) {
        const w = (c * k * ROWS) % WINDOW
        a += x[c * ROWS + r]! * cos[w]!
        b -= x[c * ROWS + r]! * sin[w]!
      }
      re[r * COLS + k] = a
      im[r * COLS + k] = b
    }
  }
  for (let bin = 0; bin < BINS; bin++) {
    let a = 0
    let b = 0
    for (let r = 0; r < ROWS; r++) {
      const at = r * COLS + (bin % COLS)
      const w = (r * bin) % WINDOW
      a += re[at]! * cos[w]! + im[at]! * sin[w]!
      b += im[at]! * cos[w]! - re[at]! * sin[w]!
    }
    out[bin] = a * a + b * b
  }
}

export function features(sound: Float32Array): Float32Array {
  const heard = sound.subarray(Math.max(0, sound.length - HEARD_S * RATE))
  const pad = WINDOW / 2
  const x = new Float64Array(HEARD_S * RATE + WINDOW)
  let mean = 0
  const length = HEARD_S * RATE
  const before = length - heard.length
  for (const v of heard) mean += v / length
  let variance = (before / length) * mean ** 2
  for (const v of heard) variance += (v - mean) ** 2 / length
  const scale = 1 / Math.sqrt(variance + 1e-7)
  for (let i = 0; i < length; i++) x[pad + i] = ((i < before ? 0 : heard[i - before]!) - mean) * scale
  for (let i = 0; i < pad; i++) {
    x[i] = x[2 * pad - i]!
    x[x.length - 1 - i] = x[x.length - 1 - 2 * pad + i]!
  }
  const frames = HEARD_S * 100
  const out = new Float32Array(MELS * frames)
  const cut = new Float64Array(WINDOW)
  const spectrum = new Float64Array(BINS)
  let most = -Infinity
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < WINDOW; i++) cut[i] = x[f * HOP + i]! * hann[i]!
    power(cut, spectrum)
    for (let m = 0; m < MELS; m++) {
      const { first, weights } = bands[m]!
      let sum = 0
      for (let i = 0; i < weights.length; i++) sum += weights[i]! * spectrum[first + i]!
      const v = Math.log10(Math.max(1e-10, sum))
      out[m * frames + f] = v
      if (v > most) most = v
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i]!, most - 8) + 4) / 4
  return out
}

// --- is he speaking: 100 ms of speech to begin, 100 ms of silence to end

const VAD_STEP = 512
const VAD_BEFORE = 64
const HOLD = RATE / 10
/** In silence it remembers what was before, and then misses every third short word: it begins anew this often. */
const ANEW = RATE

class Speech {
  speaking = false
  private state: Float32Array = new Float32Array(2 * 128)
  private input = new Float32Array(VAD_BEFORE + VAD_STEP)
  private at = 0
  private began = 0
  private ended = 0
  private quiet = 0
  private lastSound = -Infinity
  private vad: Model

  constructor(vad: Model) {
    this.vad = vad
  }

  /** Not even a sound that may become speech, for as long as the last frame. */
  get still() {
    return !this.speaking && !this.began && this.at - this.lastSound >= FRAME
  }

  async step(sound: Float32Array) {
    const { Tensor } = onnx()
    this.input.copyWithin(0, VAD_STEP)
    this.input.set(sound, VAD_BEFORE)
    const out = await this.vad.run({
      input: new Tensor('float32', this.input, [1, this.input.length]),
      state: new Tensor('float32', this.state, [2, 1, 128]),
      sr: new Tensor('int64', BigInt64Array.of(BigInt(RATE)), []),
    })
    this.state = out['stateN']!.data as Float32Array
    this.at += VAD_STEP
    const p = out['output']!.data[0] as number
    if (p > 0.35) this.lastSound = this.at
    this.quiet = this.speaking || p > 0.35 ? 0 : this.quiet + VAD_STEP
    if (this.quiet >= ANEW) {
      this.state = new Float32Array(2 * 128)
      this.quiet = 0
    }
    if (p > 0.5) {
      this.ended = 0
      this.began ||= this.at
      this.speaking ||= this.at - this.began >= HOLD
    } else if (!this.speaking) this.began = 0
    else if (p <= 0.35) {
      this.ended ||= this.at
      if (this.at - this.ended >= HOLD) {
        this.speaking = false
        this.began = this.ended = 0
      }
    }
  }
}

export class Turn {
  spoke = false
  /** Seconds into the stream: now, and when he last spoke. */
  at = 0
  lastSpeech = 0
  private speech: Speech
  private rest = new Float32Array(0)
  private score = 0
  private looks = 0
  private sound: Float32Array[] = []

  private models: TurnModels

  constructor(models: TurnModels) {
    this.models = models
    this.speech = new Speech(models.vad)
  }

  get speaking() {
    return this.speech.speaking
  }

  get still() {
    return this.speech.still
  }

  get silence() {
    return this.spoke ? this.at - this.lastSpeech : 0
  }

  reset() {
    this.spoke = false
    this.score = this.looks = 0
    this.sound = []
  }

  /** 80 ms known to be silent, after he spoke: no model is asked. */
  pass() {
    this.at += FRAME_S
    if (!this.speaking) return
    this.lastSpeech = this.at
    this.speech = new Speech(this.models.vad)
  }

  /** 80 ms of sound; how sure it is that his turn is over, 0 to 1. */
  async step(frame: Float32Array): Promise<number> {
    this.at += FRAME_S
    const all = new Float32Array(this.rest.length + frame.length)
    all.set(this.rest)
    all.set(frame, this.rest.length)
    let from = 0
    for (; all.length - from >= VAD_STEP; from += VAD_STEP) await this.speech.step(all.subarray(from, from + VAD_STEP))
    this.rest = all.slice(from)
    if (this.speech.speaking) {
      this.spoke = true
      this.lastSpeech = this.at
      this.score = this.looks = 0
    }
    if (!this.spoke) return 0
    this.sound.push(frame)
    if (this.sound.length > KEPT_FRAMES) this.sound.shift()
    if (this.silence < LOOKS_S[0]!) return 0
    if (this.score < SOUNDS_FINISHED && this.silence >= (LOOKS_S[this.looks] ?? Infinity)) {
      this.looks++
      this.score = Math.max(this.score, await this.models.finished(joined(this.sound)))
    }
    const [from_s, to_s] = this.score < SOUNDS_OPEN ? THINKS_RAMP_S : RAMP_S
    return Math.max(this.score, Math.min(1, Math.max(0, (this.silence - from_s) / (to_s - from_s))))
  }
}

export function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}
