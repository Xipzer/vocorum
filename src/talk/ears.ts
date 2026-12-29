// The hearing of one talk: his sound becomes words (recognizer.ts), and turn.ts says when he has finished.
// One stream for the whole talk: silence fills the gaps, so both go on in real time.

import { log } from './libs.ts'
import { FRAME, joined, LAST_WORD_S, NEW_TURN_AFTER_S, RATE, Turn, type TurnModels } from './turn.ts'

/** The words of one talk. Its two makers: recognizer.ts on the processor, nemo.ts on a graphics card. */
export type Words = {
  /** 16 kHz sound; the pieces of words heard since. One that begins a word begins with a space. `must`: he spoke
   *  and is silent, and no word of it is spelled yet. */
  read(sound: Float32Array, must: boolean): Promise<string[]>
  /** Seconds of sound the words are read from so far. */
  readonly at: number
  /** The sound up to there is left out: nobody spoke. Without it all of it is read. */
  skipTo?(at: number): void
  /** A new turn: what is spelled next does not lean on the last one. */
  reset(): void
  close(): void
}
export type HearingModels = { words(): Words; turn: TurnModels }
/** Whether he is heard: `soon` while the hearing is on its way, and what he says is kept; `not` once that is too much. */
export type Hears = 'yes' | 'soon' | 'not'
export type EarsEvents = {
  word(text: string): void
  /** Every 80 ms from when he speaks until his turn is long over: how sure it is that he has finished, 0 to 1;
   *  0 while he speaks. */
  finished(p: number): void
  /** Every 80 ms: for how long he has been speaking now, in ms; 0 when he is silent. */
  speaking(ms: number): void
  /** After `finish`: all he said is spelled. */
  over(): void
  /** `yes` until it is told otherwise. */
  hears?(state: Hears): void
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

// After a mute. A soft last word ("the light on at") is often spelled only when the hearing has read a second of silence
// after it, a word said alone ("right") up to three. The hearing on the processor leaves the last 0.72 s unread.
const LAST_WORD_MUTED_S = 1
const PUT_IN_S = 3.2
const UNREAD_S = 0.72
/** Where a word is spelled already, a slow hearing does not read that whole second. */
const LAST_WORD_MUTED_MS = 450
const SILENCE = new Float32Array(FRAME)
/** While nobody speaks no words are looked for: that takes half a processor, all through a talk. So much of the sound
 *  before his voice is noticed is read with it, for a soft beginning: 0.48 s. */
const BEFORE = 6

export class Ears {
  private hearing: HearingModels
  private on: EarsEvents
  private recognizer: Words
  private turn: Turn
  private ticker: NodeJS.Timeout
  private waiting = new Float32Array(0)
  private frames: Float32Array[] = []
  private most = MOST_WAITING
  private busy = false
  private quiet = 0
  private waitsFor = QUIET_TICKS
  private word = ''
  private spelled = false
  /** The last sound while nobody speaks, and whether some before it is left out. */
  private unread: Float32Array[] = []
  private skips = false
  /** Seconds into the stream: when he last began to speak, and how far the words were read when the last one was spelled. */
  private beganAt = 0
  private spelledAt = -1
  private speakingMs = 0
  /** Seconds into the stream at which the silence that `finish` put in ends. */
  private finishing: number | null = null
  private finishingAt = 0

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
    if (sound.length <= RATE) return
    // It was kept while the hearing was on its way (strengths.ts): late, not too much.
    for (; this.waiting.length >= FRAME; this.waiting = this.waiting.subarray(FRAME)) this.frames.push(this.waiting.slice(0, FRAME))
    this.most = this.frames.length + MOST_WAITING
  }

  /** So many ms may pass without his sound before that is a silence: longer where it stopped in the middle of a word, as then it
   *  is on its way. Without them, the usual. */
  waits(ms?: number) {
    this.waitsFor = ms === undefined ? QUIET_TICKS : ms / FRAME_MS
    this.quiet = 0
  }

  /** He has muted himself: what he said is his turn, at once. The silence that shows it is not waited for but put in. */
  finish() {
    const rest = new Float32Array(FRAME * Math.ceil(this.waiting.length / FRAME))
    rest.set(this.waiting)
    this.waiting = new Float32Array(0)
    for (let i = 0; i < rest.length; i += FRAME) this.frames.push(rest.slice(i, i + FRAME))
    for (let s = 0; s < PUT_IN_S; s += FRAME / RATE) this.frames.push(SILENCE)
    this.finishing = this.turn.at + (this.frames.length * FRAME) / RATE
    this.finishingAt = performance.now()
    if (!this.busy) void this.listen()
    // The words are looked for more often than he speaks: he waits for them.
    const hurry = setInterval(() => {
      if (this.finishing === null) return clearInterval(hurry)
      if (this.busy) return
      this.frames.push(SILENCE)
      void this.listen()
    }, FRAME_MS / 4)
  }

  /** He goes on before that was through: the silence put in was none of his. */
  goOn() {
    if (this.finishing === null) return
    this.finishing = null
    this.frames = this.frames.filter((frame) => frame !== SILENCE)
    this.turn.lastSpeech = this.turn.at
  }

  close() {
    clearInterval(this.ticker)
    this.finishing = null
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
    if (this.quiet > this.waitsFor) {
      const frame = new Float32Array(FRAME)
      frame.set(this.waiting)
      this.waiting = new Float32Array(0)
      this.frames.push(frame)
    }
    this.most = Math.max(MOST_WAITING, Math.min(this.most, this.frames.length + MOST_WAITING))
    if (this.frames.length > this.most) {
      log('talk: this computer is too busy to listen in time, so some of what was said is lost')
      this.frames.length = 0
      this.recognizer.close()
      this.recognizer = this.hearing.words()
      this.turn = new Turn(this.hearing.turn)
      this.endWord()
      this.spelled = this.skips = false
      this.unread = []
      this.beganAt = 0
      this.spelledAt = -1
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
    const known = frame === SILENCE && turn.spoke
    if (known) turn.pass()
    const p = known ? 0 : await turn.step(frame)
    this.speakingMs = turn.speaking ? this.speakingMs + FRAME_MS : 0
    this.on.speaking(this.speakingMs)
    if (turn !== this.turn) return
    if (this.speakingMs === FRAME_MS) this.beganAt = turn.at
    const pieces = await this.words(frame)
    if (turn !== this.turn) return
    if (pieces.length) this.spelledAt = recognizer.at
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
    if (turn.spoke && this.finishing === null) this.on.finished(whole ? p : 0)
    const over = this.finishing !== null && this.isOver(this.finishing)
    if (over) {
      this.finishing = null
      this.frames = this.frames.filter((frame) => frame !== SILENCE)
      this.on.over()
    }
    if (over || (this.finishing === null && turn.silence >= NEW_TURN_AFTER_S && whole)) {
      if (!read && !this.spelled) log(`talk: no word came of what was said ${NO_SIGN_S} s ago: the hearing is given up and begins anew, or it was no word`)
      turn.reset()
      recognizer.reset()
      this.spelled = false
    }
  }

  private async words(frame: Float32Array): Promise<string[]> {
    const { recognizer, turn, unread } = this
    unread.push(frame)
    // A word said alone after a pause is as long in doubt as one that begins his turn: one of before the pause says nothing of it.
    const spelled = !turn.spoke || (this.spelledAt >= this.beganAt && recognizer.at >= turn.lastSpeech + LAST_WORD_MUTED_S)
    if (recognizer.skipTo && turn.still && spelled && this.finishing === null) {
      if (unread.length > BEFORE) this.skips = !!unread.shift()
      return []
    }
    if (this.skips) recognizer.skipTo!(turn.at - (unread.length * FRAME) / RATE)
    this.skips = false
    this.unread = []
    return recognizer.read(joined(unread), turn.silence > 0 && !this.spelled)
  }

  private isOver(end: number) {
    const { recognizer, turn } = this
    // He had said nothing, or it was his turn already.
    if (!turn.spoke) return turn.at > end - PUT_IN_S + LAST_WORD_S
    if (turn.silence > NO_SIGN_S) return true
    if (turn.silence < LAST_WORD_S) return false
    if (!this.spelled) return recognizer.at >= end - UNREAD_S
    const slow = performance.now() - this.finishingAt > LAST_WORD_MUTED_MS
    return recognizer.at >= turn.lastSpeech + (slow ? LAST_WORD_S : LAST_WORD_MUTED_S)
  }

  private endWord() {
    const { word } = this
    this.word = ''
    if (word) this.on.word(word)
  }
}
