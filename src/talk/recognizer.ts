// His words from his sound, as he speaks: NVIDIA's Nemotron Speech Streaming (English), in the ONNX form
// the sherpa-onnx project makes of it, run by ONNX Runtime on the processor. Every 560 ms the encoder
// reads 650 ms of sound with what it remembers, and the decoder and joiner spell what it heard, piece by
// piece. What is spelled is never taken back. (The form for steps of 160 ms costs as much for each step,
// three and a half times as much in all: more than many computers have.)

import fs from 'node:fs'
import { onnx, openModel, type Model } from './libs.ts'
import { mel, spectrum } from './mel.ts'

const RATE = 16_000
const HOP = 160
const WINDOW = 400
const FFT = 512
const MELS = 128
/** Frames of 10 ms the encoder reads at once, and how far it goes on. */
const READS = 65
const STEP = 56
const LAYERS = 24
const REMEMBERS = 70
const WIDTH = 1024
const DECODER = 640
const MOST_PER_FRAME = 10
/** How much less sure than "nothing" a word may be where one must be. */
const DOUBT = 3

type Data = { data: Float32Array | BigInt64Array | Int32Array; dims: number[] }
export type RecognizerModels = { encoder: Model; decoder: Model; joiner: Model; pieces: string[] }

export async function recognizerModels(files: { encoder: string; decoder: string; joiner: string; tokens: string }): Promise<RecognizerModels> {
  const [encoder, decoder, joiner] = await Promise.all([openModel(files.encoder, 1), openModel(files.decoder, 1), openModel(files.joiner, 1)])
  const pieces: string[] = []
  for (const line of fs.readFileSync(files.tokens, 'utf8').split('\n')) {
    const cut = line.lastIndexOf(' ')
    if (cut > 0) pieces[Number(line.slice(cut + 1))] = line.slice(0, cut)
  }
  const models = { encoder, decoder, joiner, pieces }
  await new Recognizer(models).read(new Float32Array(RATE)) // the first run is the slow one
  return models
}

const bands = mel(MELS, FFT, RATE)
const hann = Float64Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WINDOW - 1)))

export class Recognizer {
  private models: RecognizerModels
  // Sound not yet made into frames; it begins with the half window before the first one.
  private sound = new Float32Array(WINDOW / 2 - HOP / 2)
  private frames: Float32Array[] = []
  private memory: { channel: Data; time: Data; length: Data }
  private state!: { out: Data; a: Data; b: Data }
  private fresh = true
  /** Seconds of sound the words are read from so far. */
  at = 0

  constructor(models: RecognizerModels) {
    this.models = models
    const { Tensor } = onnx()
    this.memory = {
      channel: new Tensor('float32', new Float32Array(LAYERS * REMEMBERS * WIDTH), [1, LAYERS, REMEMBERS, WIDTH]),
      time: new Tensor('float32', new Float32Array(LAYERS * WIDTH * 8), [1, LAYERS, WIDTH, 8]),
      length: new Tensor('int64', BigInt64Array.of(0n), [1]),
    }
  }

  /** A new turn: what is spelled next does not lean on the last one. */
  reset() {
    this.fresh = true
  }

  /** 16 kHz sound; the pieces of words heard since. One that begins a word begins with a space. `must`: he spoke
   *  and is silent, and no word of it is spelled yet. Of a "no" on its own the model is long in doubt, and of
   *  some it never says a thing. */
  async read(sound: Float32Array, must = false): Promise<string[]> {
    const all = new Float32Array(this.sound.length + sound.length)
    all.set(this.sound)
    all.set(sound, this.sound.length)
    let from = 0
    for (; all.length - from >= WINDOW; from += HOP) this.frames.push(frame(all.subarray(from, from + WINDOW)))
    this.sound = all.slice(from)
    const out: string[] = []
    while (this.frames.length >= READS) {
      await this.step(this.frames.slice(0, READS), out, must)
      this.frames.splice(0, STEP)
      this.at += (STEP * HOP) / RATE
    }
    return out
  }

  private async step(frames: Float32Array[], out: string[], must: boolean) {
    const { Tensor } = onnx()
    const { encoder, joiner, pieces } = this.models
    const input = new Float32Array(MELS * READS)
    for (let f = 0; f < READS; f++) for (let m = 0; m < MELS; m++) input[m * READS + f] = frames[f]![m]!
    const heard = await encoder.run({
      audio_signal: new Tensor('float32', input, [1, MELS, READS]),
      length: new Tensor('int64', BigInt64Array.of(BigInt(READS)), [1]),
      cache_last_channel: this.memory.channel,
      cache_last_time: this.memory.time,
      cache_last_channel_len: this.memory.length,
    })
    this.memory = { channel: heard['cache_last_channel_next']!, time: heard['cache_last_time_next']!, length: heard['cache_last_channel_next_len']! }
    if (this.fresh) await this.spell(null)
    const { data, dims } = heard['outputs'] as Data
    const count = dims[2]!
    const blank = pieces.length - 1
    for (let t = 0; t < count; t++) {
      const at = new Float32Array(WIDTH)
      for (let i = 0; i < WIDTH; i++) at[i] = data[i * count + t] as number
      const encoded = new Tensor('float32', at, [1, WIDTH, 1])
      for (let n = 0; n < MOST_PER_FRAME; n++) {
        const scores = (await joiner.run({ encoder_outputs: encoded, decoder_outputs: this.state.out }))['outputs']!.data as Float32Array
        if (must && !out.length) scores[blank]! -= DOUBT
        let best = 0
        for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i
        if (best === blank) break
        out.push(pieces[best]!.replace('▁', ' '))
        await this.spell(best)
      }
    }
  }

  // The decoder takes the piece just spelled; null: it begins anew.
  private async spell(piece: number | null) {
    const { Tensor } = onnx()
    const nothing = () => new Tensor('float32', new Float32Array(2 * DECODER), [2, 1, DECODER])
    const r = await this.models.decoder.run({
      targets: new Tensor('int32', Int32Array.of(piece ?? this.models.pieces.length - 1), [1, 1]),
      target_length: new Tensor('int32', Int32Array.of(1), [1]),
      'states.1': piece === null ? nothing() : this.state.a,
      'onnx::Slice_3': piece === null ? nothing() : this.state.b,
    })
    this.state = { out: r['outputs']!, a: r['states']!, b: r['162']! }
    this.fresh = false
  }
}

const re = new Float64Array(FFT)
const im = new Float64Array(FFT)

// One frame of the log mel features the model was made with (NeMo's: pre-emphasis 0.97, a Hann window).
function frame(sound: Float32Array): Float32Array {
  re.fill(0)
  im.fill(0)
  for (let i = 0; i < WINDOW; i++) re[i] = (sound[i]! - 0.97 * sound[Math.max(0, i - 1)]!) * hann[i]!
  spectrum(re, im)
  return Float32Array.from(bands, ({ first, weights }) => {
    let sum = 0
    for (let i = 0; i < weights.length; i++) sum += weights[i]! * (re[first + i]! ** 2 + im[first + i]! ** 2)
    return Math.log(sum + 2 ** -24)
  })
}
