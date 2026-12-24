// The hearing of one talk: his sound becomes words (recognizer.ts), and turn.ts says when he has finished.
// One stream for the whole talk: silence fills the gaps, so both go on in real time.

import { log } from './libs.ts'
import { FRAME, LAST_WORD_S, NEW_TURN_AFTER_S, RATE, Turn, type TurnModels } from './turn.ts'

/** The words of one talk. Its two makers: recognizer.ts on the processor, nemo.ts on a graphics card. */
export type Words = {
  /** 16 kHz sound; the pieces of words heard since. One that begins a word begins with a space. `must`: he spoke
   *  and is silent, and no word of it is spelled yet. */
  read(sound: Float32Array, must: boolean): Promise<string[]>
  /** Seconds of sound the words are read from so far. */
  readonly at: number
  /** A new turn: what is spelled next does not lean on the last one. */
  reset(): void
  close(): void
}
export type HearingModels = { words(): Words; turn: TurnModels }
export type EarsEvents = {
  word(text: string): void
  /** Every 80 ms from when he speaks until his turn is long over: how sure it is that he has finished, 0 to 1;
   *  0 while he speaks. */
  finished(p: number): void
  /** Every 80 ms: for how long he has been speaking now, in ms; 0 when he is silent. */
  speaking(ms: number): void
  /** After `finish`: all he said is spelled. */
  over(): void
}

/** Silent for so long, he has said it all, also where the words are not read that far: they hang, or it was a cough and
 *  there are none to tell of. */
const NO_SIGN_S = 10
const FRAME_MS = (FRAME / RATE) * 1000
const MOST_PER_TICK = 6
/** No sound for this many frames: he is silent, or has muted his microphone. */
const QUIET_TICKS = 2
// A computer that cannot keep up: what waits for longer than this is dropped, or he is answered to what
// he said long ago.
const MOST_WAITING = 10_000 / FRAME_MS

// Silence enough for every hearing to spell what came before it: the one on the processor goes on in steps of 560 ms.
const SPELLED_AFTER_S = 0.96

export class Ears {
  private hearing: HearingModels
  private on: EarsEvents
  private recognizer: Words
  private turn: Turn
  private ticker: NodeJS.Timeout
  private waiting = new Float32Array(0)
  private frames: Float32Array[] = []
  private busy = false
  private quiet = 0
  private word = ''
  private spelled = false
  private speakingMs = 0
  /** Frames until `finish` is through where he said nothing. */
  private finishing: number | null = null

  constructor(hearing: HearingModels, on: EarsEvents) {
    this.hearing = hearing
    this.on = on
    this.recognizer = hearing.words()
    this.turn = new Turn(hearing.turn)
    this.ticker = setInterval(() => this.tick(), FRAME_MS)
  }

  push(sound: Float32Array) {
    const all = new Float32Array(this.waiting.length + sound.length)
    all.set(this.waiting)
    all.set(sound, this.waiting.length)
    this.waiting = all
  }

  /** He has muted himself: what he said is his turn, at once. The silence that shows it is not waited for but put in. */
  finish() {
    const rest = new Float32Array(FRAME * Math.ceil(this.waiting.length / FRAME))
    rest.set(this.waiting)
    this.waiting = new Float32Array(0)
    for (let i = 0; i < rest.length; i += FRAME) this.frames.push(rest.slice(i, i + FRAME))
    for (let s = 0; s < SPELLED_AFTER_S; s += FRAME / RATE) this.frames.push(new Float32Array(FRAME))
    this.finishing = this.frames.length
    if (!this.busy) void this.listen()
  }

  /** He goes on before that was through. */
  goOn() {
    this.finishing = null
  }

  close() {
    clearInterval(this.ticker)
    this.recognizer.close()
    this.frames.length = 0
  }

  // His sound as it comes, and silence where none does. Packets come late and in bursts, so what is less
  // than a frame waits for its rest: silence put in between would cut his words in two.
  private tick() {
    let taken = 0
    for (; this.waiting.length >= FRAME && taken < MOST_PER_TICK; taken++) {
      this.frames.push(this.waiting.slice(0, FRAME))
      this.waiting = this.waiting.slice(FRAME)
    }
    this.quiet = taken ? 0 : this.quiet + 1
    if (this.quiet > QUIET_TICKS) {
      const frame = new Float32Array(FRAME)
      frame.set(this.waiting)
      this.waiting = new Float32Array(0)
      this.frames.push(frame)
    }
    if (this.frames.length > MOST_WAITING) {
      log('talk: this computer is too busy to listen in time, so some of what was said is lost')
      this.frames.length = 0
      this.recognizer.close()
      this.recognizer = this.hearing.words()
      this.turn = new Turn(this.hearing.turn)
      this.endWord()
      this.spelled = false
    }
    if (!this.busy) void this.listen()
  }

  private async listen() {
    this.busy = true
    try {
      for (let frame = this.frames.shift(); frame; frame = this.frames.shift()) await this.step(frame)
    } catch (error) {
      log('talk: the hearing failed:', (error as Error).message)
    } finally {
      this.busy = false
    }
  }

  private async step(frame: Float32Array) {
    const { recognizer, turn } = this
    const p = await turn.step(frame)
    this.speakingMs = turn.speaking ? this.speakingMs + FRAME_MS : 0
    this.on.speaking(this.speakingMs)
    const pieces = await recognizer.read(frame, turn.silence > 0 && !this.spelled)
    if (turn !== this.turn) return
    // Without his voice there is no word: after a turn is forgotten its last one is sometimes spelled again.
    if (!turn.spoke) pieces.length = 0
    if (pieces.length) this.spelled = true
    for (const piece of pieces) {
      if (piece.startsWith(' ')) this.endWord()
      this.word += piece.trimStart()
    }
    // The words come after the sound: he has not finished before those he said last are in.
    const read = recognizer.at >= turn.lastSpeech + LAST_WORD_S
    const whole = read || turn.silence > NO_SIGN_S
    if (turn.silence >= LAST_WORD_S && whole) this.endWord()
    // Once the turn is forgotten its 0 says nothing: 0 is for "he speaks".
    if (turn.spoke) this.on.finished(whole ? p : 0)
    const over = this.finishing !== null && (turn.spoke ? turn.silence >= LAST_WORD_S && whole : --this.finishing <= 0)
    if (over) {
      this.finishing = null
      this.on.over()
    }
    if (over || (turn.silence >= NEW_TURN_AFTER_S && whole)) {
      if (!read && !this.spelled) log(`talk: no word came of what was said ${NO_SIGN_S} s ago: the hearing is given up and begins anew, or it was no word`)
      turn.reset()
      recognizer.reset()
      this.spelled = false
    }
  }

  private endWord() {
    const { word } = this
    this.word = ''
    if (word) this.on.word(word)
  }
}
