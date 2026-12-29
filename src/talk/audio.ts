// Sound between a talk room and the Talk bot. In: his Opus packets, as 16 kHz samples. Out: the voice's
// 24 kHz samples at his pace, as the Opus packets the player sends.

import { Readable } from 'node:stream'
import type { VoiceReceiver } from '@discordjs/voice'
import { log, opusDecoder, opusEncoder, voiceLib, type OpusDecoder, type OpusEncoder } from './libs.ts'
import { Stretch } from './stretch.ts'

export const VOICE_RATE = 24_000

export type HeardStats = { starts: number; packets: number; lastPacketAt: number }

/** What a page sends last of what he says (web/src/voice.ts), as every Discord client does. */
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe])

/** His sound, packet by packet, with its loudness (as 16 bit samples have it); `ends`: he pauses after it. Subscribes again each time
 *  he starts to speak and the stream is gone or silent: after a reconnect one long subscription can stay
 *  on a dead source and give nothing. */
export function hear(receiver: VoiceReceiver, userId: string, sink: (sound: Float32Array, ends: boolean) => void, onLevel: (rms: number) => void, stats: HeardStats): () => void {
  let opus: ReturnType<VoiceReceiver['subscribe']> | null = null
  let decoder: OpusDecoder | null = null
  let closed = false
  const detach = () => {
    opus?.removeAllListeners('data')
    opus?.destroy()
    decoder?.delete()
    opus = decoder = null
  }
  // The receiver hands out the old stream again until that one has closed.
  let pending = false
  const attach = () => {
    if (pending) return
    const old = opus
    detach()
    if (!old || receiver.subscriptions.get(userId) !== old) return subscribe()
    pending = true
    old.once('close', () => {
      pending = false
      subscribe()
    })
  }
  const subscribe = () => {
    if (closed) return
    const mine = receiver.subscribe(userId, { end: { behavior: voiceLib().EndBehaviorType.Manual } })
    const reads = opusDecoder(16_000)
    opus = mine
    decoder = reads
    mine.on('data', (packet: Buffer) => {
      let pcm: Buffer
      try {
        pcm = reads.decode(packet)
      } catch {
        return // one broken packet
      }
      stats.packets++
      stats.lastPacketAt = Date.now()
      const sound = new Float32Array(pcm.length >> 1)
      let sum = 0
      for (let i = 0; i < sound.length; i++) {
        const v = pcm.readInt16LE(i * 2) / 32768
        sound[i] = v
        sum += v * v
      }
      onLevel(Math.sqrt(sum / Math.max(1, sound.length)) * 32768)
      sink(sound, packet.equals(SILENCE))
    })
    mine.on('error', (error) => log('talk: his sound broke off:', error.message))
    mine.on('close', () => setTimeout(() => { if (!closed && opus === mine) attach() }, 200))
  }
  const onStart = (id: string) => {
    if (id !== userId) return
    stats.starts++
    if (!opus || opus.destroyed || receiver.subscriptions.get(userId) !== opus) return attach()
    const at = Date.now()
    setTimeout(() => { if (!closed && stats.lastPacketAt < at) attach() }, 1500)
  }
  receiver.speaking.on('start', onStart)
  attach()
  return () => {
    closed = true
    receiver.speaking.off('start', onStart)
    detach()
  }
}

/** The same sound at another rate. */
export function resample(sound: Float32Array, from: number, to: number): Float32Array {
  const step = from / to
  // Above what both rates hold there is nothing to keep.
  const cut = Math.min(1, to / from) * 0.95
  const reach = Math.ceil(12 / cut)
  const out = new Float32Array(Math.round(sound.length / step))
  const weights = new Map<number, Float32Array>()
  for (let i = 0; i < out.length; i++) {
    const at = i * step
    const near = Math.floor(at)
    // The same few places between two samples come again and again.
    const place = Math.round((at - near) * 1000)
    let w = weights.get(place)
    if (!w) {
      w = new Float32Array(2 * reach)
      let all = 0
      for (let k = 0; k < w.length; k++) {
        const x = k - reach + 1 - place / 1000
        const y = Math.PI * cut * x
        all += w[k] = Math.abs(x) >= reach ? 0 : (y === 0 ? 1 : Math.sin(y) / y) * (0.5 + 0.5 * Math.cos((Math.PI * x) / reach))
      }
      for (let k = 0; k < w.length; k++) w[k]! /= all
      weights.set(place, w)
    }
    let sum = 0
    for (let k = 0; k < w.length; k++) sum += (sound[near + k - reach + 1] ?? 0) * w[k]!
    out[i] = sum
  }
  return out
}

const FRAME = VOICE_RATE / 50 // 20 ms, one Opus packet

/** What the player plays, as Opus packets. The sound is held as it came, and sped up and packed only as it is
 *  read, so a new pace is heard at once in all that is still to come. */
export class SoundOut extends Readable {
  private waiting = false
  private kicked = false
  private ended = false
  private over = false
  private speech = new Stretch()
  private left = new Float32Array(0)
  private taken = 0
  private all: Float32Array[] = []
  private marks: Array<{ at: number; played: () => void }> = []
  private encoder: OpusEncoder | null = null
  private pace: () => number

  constructor(pace: () => number) {
    super({ objectMode: true, highWaterMark: 1 })
    this.pace = pace
  }

  override _read() {
    const frame = this.frame()
    if (frame) this.push(frame)
    else if (this.ended) {
      this.over = true
      this.push(null)
    } else this.waiting = true
  }

  override _destroy(error: Error | null, done: (error?: Error | null) => void) {
    this.encoder?.delete()
    this.encoder = null
    done(error)
  }

  private frame(): Buffer | null {
    let have = this.left
    while (have.length < FRAME) {
      // Nothing more queued is the end of a sentence, as they come whole: its last bit goes out now, not
      // with the next one.
      const more = this.speech.pull(this.pace()) ?? this.speech.flush()
      if (!more && !have.length) return null
      const all = new Float32Array(more ? have.length + more.length : FRAME)
      all.set(have)
      if (more) all.set(more, have.length)
      have = all
    }
    this.left = have.slice(FRAME)
    const at = this.taken - this.speech.waiting
    while (this.marks[0] && this.marks[0].at <= at) this.marks.shift()!.played()
    const pcm = Buffer.alloc(FRAME * 2)
    for (let i = 0; i < FRAME; i++) pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(have[i]! * 32767))), i * 2)
    return (this.encoder ??= opusEncoder(VOICE_RATE)).encode(pcm, FRAME)
  }

  // Once the caller is done: a sentence comes in many pieces at once, and its first alone is not its end.
  private kick() {
    if (!this.waiting || this.kicked) return
    this.kicked = true
    queueMicrotask(() => {
      this.kicked = false
      if (!this.waiting || this.destroyed) return
      this.waiting = false
      this._read()
    })
  }

  /** More to say while this still plays goes on the same stream: a second one would cut it off. `kept`: also where it does not. */
  reopen(kept = false): boolean {
    if (!kept && (this.over || this.destroyed)) return false
    this.ended = false
    return true
  }

  play(sound: Float32Array) {
    this.speech.push(sound)
    this.all.push(sound)
    this.taken += sound.length
    this.kick()
  }

  /** Tells once all that is queued until now is played, or `before` seconds sooner; never when it is cut off before. */
  mark(played: () => void, before = 0) {
    this.marks.push({ at: this.taken - before * VOICE_RATE, played })
  }

  finish() {
    this.ended = true
    this.kick()
  }

  /** What is not played yet, and `back` samples before it, as a new one. This one is then to be cut off. It knows all that
   *  came before as well, so that it can go back further yet. */
  rest(back: number): SoundOut {
    const rest = new SoundOut(this.pace)
    const from = Math.max(0, this.taken - this.speech.waiting - this.left.length - back)
    let at = 0
    for (const sound of this.all) {
      if (at + sound.length > from) rest.speech.push(sound.subarray(Math.max(0, from - at)))
      at += sound.length
    }
    rest.all = [...this.all]
    rest.taken = this.taken
    rest.marks = [...this.marks]
    rest.ended = this.ended
    return rest
  }

  /** Seconds not played yet. */
  get seconds() {
    return (this.speech.waiting + this.left.length) / VOICE_RATE
  }

  /** Drops what is queued and ends cleanly: destroyed, the player would error and skip its silence, and
   *  the listener would hear the last syllable buzz on. */
  cutOff() {
    this.marks = []
    this.all = []
    this.speech.clear()
    this.left = new Float32Array(0)
    this.finish()
  }
}
