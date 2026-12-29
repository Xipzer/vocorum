// One talk: it listens all the time, takes a turn when he has finished, says the reply sentence by
// sentence, and stops at once when he speaks over it.
//
//   listen ──he has finished──► onTurn ──► say() … endReply() ──► listen
//                                            │
//                  he speaks over it ──► silent ──his words──► cut off, onCutIn
//                                          └──a cough, "mhm", "yes"──► it goes on

import type { AudioPlayer, VoiceConnection } from '@discordjs/voice'
import { hear, SoundOut, VOICE_RATE, type HeardStats } from './audio.ts'
import type { EarsEvents, Hears } from './ears.ts'
import type { EarsLike, Hearing } from './hearing.ts'
import { voiceLib } from './libs.ts'
import { Mouth, type Voice } from './mouth.ts'

// Said along with the reply, not over it. "No" is not among them: it is meant to stop the agent.
// A hum is spelled in many ways: "mhm", "MM hum", "MMH UM". Often there are two: "yeah, okay".
const ALONG = /^((yeah|yep|yup|yes|ok(ay)?|al(l ?)?right|oh|ah|uh[\s-]?huh|uh|(?=[hu-]*m)[mhu-]+|right|true|sure|lol|haha+|nice|cool|got it|go on|i see|wow)(?![\w'-])[.!?,\s]*)+$/i
// Of these, what is no answer either. "Yes" and "yeah" are one to a question, and where the reply was at its end.
const NOTHING_SAID = /^((?=.*m)[mhu\s-]+|uh-?huh|right|lol|haha+|nice|cool|i see|wow)[.!,\s]*$/i
// Ends on a word or a comma that asks for more: the sentence is not finished. Not "that", "this", "on", "to", "then", "maybe":
// finished ones end on them as well, and where one is not finished it mostly sounds so (turn.ts).
const UNFINISHED = /(,|\b(so|and|but|or|because|cause|like|um|uh|er|in|at|of|for|with|from|into|about|the|a|an|my|your|our|their|is|are|was|were|be|which|who|if|when|than|basically|actually|just|also|i|we|you|it's|i'm|i've|i'd))\s*$/i

// From hearing that he has finished to taking his turn: he may only have caught his breath.
const SURE_MS = 500
// The hearing ends every pause itself, some 4 s at most; this is for when it does not.
const NO_END_MS = 5000
/** So long he may be silent to think in such a sentence. */
const UNFINISHED_MS = 4200
/** His sound stopped in the middle of a word: so long it may be on its way (the hub says after 600 ms that it is). */
const ON_ITS_WAY_MS = 2000
/** He goes on after a hold: he has had to find his way back into the sentence. */
const BACK_IN_MS = 15_000
/** His line is there again: what he said meanwhile comes now, and after that he only has to go on speaking. */
const LINE_BACK_MS = 4000
/** So long the reply waits for that: he may have said something else. */
const SAID_MEANWHILE_MS = 700
const LAST_SOUND_MS = 60
/** A hearing that is not through by then is not waited for: what it has is his turn. */
const SPELLS_MS = 2500
/** His voice over the reply silences it after this long, sooner than the words come. Of 254 times that people in meetings
 *  said "yeah" or "mhm" to one who spoke, one in five lasted so long, and three in four 320 ms. A cough is no voice, and
 *  one in the background is not this loud (rms of 16 bit samples). */
const CUT_IN_MS = 560
/** So long is no "mhm", "yes" or cough: it ends the reply, unless all his words so far are of that kind. */
const TALKS_MS = 960
/** So long after an "okay" it is over: nothing follows it, and a reply it had silenced goes on. */
const ALONG_OVER_MS = 300
const LOUD = 600
/** Before that it gets quieter, so that he hears at once that he is heard. */
const LOW_MS = 160
/** Where it goes on it says this much again: his device had it still to play, and he spoke over the last of it. */
const AGAIN_S = 1
/** With less than this left of a whole reply, his "yes" is the answer to it. */
const AT_ITS_END_S = 2
// A reply does not begin while he speaks, nor until the words of it must be in. A voice that brings no words for
// so long is not his (a television): it holds nothing up.
const WORDS_IN_MS = 1200
const NO_WORDS_MS = 4000
// Right after joining, his page is busiest and his phone still changes its sound: a first sentence played
// then arrives as a burst. It waits for his sound, which shows his side is there, or this long.
const JOIN_HOLD_MS = 3000

/** `onOpen`: his sentence so far, before it is his turn; empty when it was none. `onSound`: the first sound of the reply goes out. Until then what he says belongs to the turn before. `onVoice`: the
 *  reply is quieter, as he may be speaking over it, full again, or cut off: his device still holds some of it. */
export type LoopHooks = { onTurn(text: string): void; onSound(): void; onCutIn(): void; onOpen?(text: string): void; onVoice?(voice: 'low' | 'full' | 'cut'): void; onHears?(state: Hears): void }
export type LoopParts = { hearing: Hearing; voice: Voice }

export class TalkLoop {
  readonly heard: HeardStats = { starts: 0, packets: 0, lastPacketAt: 0 }
  private ears: EarsLike | null = null
  private leave: (() => void) | null = null
  private stopped = false
  private liveAt = 0

  words: string[] = []
  private finished = 0
  private ending = false
  private endTimer: NodeJS.Timeout | null = null
  private muting: NodeJS.Timeout | null = null
  private held = false
  /** After a hold, until his next word: a pause heard now is still the one of before. */
  private backIn = false
  /** He has heard a question since his last turn. */
  private asked = false
  /** The reply is silent and waits for what he says: `left` seconds of it, where it is whole. */
  private silenced: { left: number } | null = null
  /** His line is broken: the reply waits for him, and his sentence stays open. */
  private away = false
  /** His sound stopped in the middle of a word, as far as his page tells: it does where a frame of silence or two came before he went on (another client sends five, an older page none). */
  private midWord = false
  private tells = false
  private silences = 0
  /** His last turn has had no sound yet. */
  private waiting = false
  private low = false
  private voiceFrom = 0
  private voiceAt = -Infinity

  private mouth: Mouth | null = null
  private out: SoundOut | null = null
  private outState: 'new' | 'held' | 'playing' = 'new'
  private loudest = 0

  private connection: VoiceConnection
  private player: AudioPlayer
  private userId: string
  private hooks: LoopHooks
  private parts: LoopParts
  private pace: () => number

  constructor(connection: VoiceConnection, player: AudioPlayer, userId: string, hooks: LoopHooks, parts: LoopParts, pace: () => number = () => 1) {
    this.connection = connection
    this.player = player
    this.userId = userId
    this.hooks = hooks
    this.parts = parts
    this.pace = pace
  }

  start() {
    if (this.stopped) return
    const on: EarsEvents = { word: (w) => this.onWord(w), finished: (p) => this.onFinished(p), speaking: (ms) => this.onSpeaking(ms), over: () => this.onOver(), hears: (state) => this.hooks.onHears?.(state) }
    this.ears = this.parts.hearing(on)
    this.leave = hear(this.connection.receiver, this.userId, (sound, ends) => this.onSoundOfHis(sound, ends), (rms) => (this.loudest = Math.max(this.loudest, rms)), this.heard)
    this.liveAt = Date.now()
  }

  private onSoundOfHis(sound: Float32Array, ends: boolean) {
    this.ears?.push(sound)
    if (!ends && this.silences > 0 && this.silences < 5) this.tells = true
    this.silences = ends ? this.silences + 1 : 0
    this.midWord = this.tells && !ends
    this.ears?.waits?.(this.midWord ? ON_ITS_WAY_MS : undefined)
  }

  stop() {
    this.stopped = true
    if (this.endTimer) clearTimeout(this.endTimer)
    if (this.muting) clearTimeout(this.muting)
    this.leave?.()
    this.ears?.close()
    this.cutOff()
  }

  // --- his turn

  onWord(word: string) {
    // The full stop of the turn before, heard only as he speaks again.
    if (!this.words.length && !/[\p{L}\p{N}]/u.test(word)) return
    this.words.push(word)
    this.backIn = false
    this.voiceFrom = performance.now()
    // "Mm hum" comes as two.
    if ((this.sounds || this.silenced) && (this.words.length >= 2 || word.length > 3) && !ALONG.test(this.words.join(' '))) this.cutIn()
    this.endIn(this.ending ? SURE_MS : NO_END_MS)
    if (!this.sounds && !this.silenced) this.hooks.onOpen?.(this.sentence)
  }

  /** What he has said that is not his turn yet. */
  get sentence() {
    return this.words.join(' ').replace(/\s+([.,!?])/g, '$1').trim()
  }

  onFinished(p: number) {
    this.finished = this.finished * 0.6 + p * 0.4
    if (!this.words.length || this.backIn) {
      this.ending = false
      this.finished = 0
      return
    }
    // He speaks again: 0 comes at once, his next word only later.
    if (p === 0 && this.ending) {
      this.ending = false
      this.finished = 0
      return this.endIn(NO_END_MS)
    }
    if (this.finished > 0.7 && !this.ending) {
      this.ending = true
      this.endIn(SURE_MS)
    }
    if (this.finished < 0.3) this.ending = false
  }

  private endIn(ms: number) {
    if (this.endTimer) clearTimeout(this.endTimer)
    if (this.held) return
    this.endTimer = setTimeout(() => this.endTurn(), ms)
  }

  /** On hold his sentence stays open for as long as he likes, muted as well. */
  hold(on: boolean, goesOnIn = BACK_IN_MS) {
    if (this.stopped || this.held === on) return
    this.held = on
    this.backIn = !on
    this.ending = false
    this.finished = 0
    if (this.words.length) this.endIn(goesOnIn)
  }

  /** His line broke: nothing is said to nobody. */
  lineBroke() {
    if (this.stopped || this.away) return
    const { sounds } = this
    this.away = true
    this.hold(true)
    if (this.midWord) this.ears?.waits?.(Infinity)
    if (!sounds) return
    this.outState = 'held'
    this.player.stop()
  }

  /** It is there again. `held`: he holds his sentence himself. `missed`: the last ms of the reply that never reached him. */
  lineBack(held: boolean, missed: number) {
    this.away = false
    this.hold(held, LINE_BACK_MS)
    this.ears?.waits?.(this.midWord ? ON_ITS_WAY_MS : undefined)
    this.again(missed)
  }

  /** The last `ms` of the reply did not reach him: from there it is said again. */
  again(ms: number) {
    const { out } = this
    if (this.stopped || !out || (!ms && !out.seconds && !this.mouth)) return
    const back = out.rest(ms ? ((ms / 1000) * this.pace() + AGAIN_S) * VOICE_RATE : 0)
    const plays = this.outState === 'playing'
    this.out = back
    this.outState = 'held'
    if (plays) this.player.stop()
    out.cutOff()
    this.low = false
    this.hooks.onVoice?.('cut')
    if (this.silenced) this.silenced.left = this.mouth ? Infinity : back.seconds
    else this.playWhenFree(performance.now() + SAID_MEANWHILE_MS)
  }

  forget() {
    this.words = []
  }

  /** The connection broke in his sentence, and this is the new one. */
  goOnWith(words: string[], held: boolean) {
    this.words = words
    this.held = held
    this.backIn = true
    this.endIn(BACK_IN_MS)
  }

  /** Muted, or his microphone let go: that is the end of what he said, and nothing has to be guessed from a pause.
   *  On again before it is sent, he goes on in the same sentence. */
  mute(muted: boolean) {
    if (this.stopped || !this.ears) return
    if (this.muting) clearTimeout(this.muting)
    this.muting = null
    if (!muted) return this.ears.goOn()
    // The news of it and his last sound come on two ways.
    this.muting = setTimeout(() => {
      this.ears?.finish()
      const through = () => {
        // Not while the hearing itself is on its way: his words come with it.
        if (this.ears?.behind?.()) this.muting = setTimeout(through, 100)
        else this.onOver()
      }
      this.muting = setTimeout(through, SPELLS_MS)
    }, LAST_SOUND_MS)
  }

  private onOver() {
    if (!this.muting) return
    clearTimeout(this.muting)
    this.muting = null
    this.voiceAt = -Infinity
    this.endTurn(true)
    if (this.silenced) this.goOn()
  }

  private endTurn(sure = false) {
    if (this.endTimer) clearTimeout(this.endTimer)
    if (!this.words.length || this.stopped || this.held) return
    const text = this.sentence
    // "Mhm" while the reply goes on is not a turn: posted, it would interrupt the agent.
    const over = this.replies
    if (over && !this.answers ? ALONG.test(text) : (over || this.waiting) && NOTHING_SAID.test(text)) return this.saidAlong()
    // "Put it on the ..." and a pause to think.
    const silent = performance.now() - this.voiceAt
    if (!sure && silent < UNFINISHED_MS && UNFINISHED.test(text)) return this.endIn(UNFINISHED_MS - silent)
    this.words = []
    this.backIn = false
    this.finished = 0
    this.ending = false
    this.waiting = true
    this.asked = false
    this.hooks.onTurn(text)
  }

  // --- speaking over the reply

  private onSpeaking(ms: number) {
    const now = performance.now()
    if (ms) {
      if (now - this.voiceAt > WORDS_IN_MS) this.voiceFrom = now
      this.voiceAt = now
    }
    const low = ms >= LOW_MS && this.loudest > LOUD && this.sounds
    if (low !== this.low && (low || !ms)) this.hooks.onVoice?.((this.low = low) ? 'low' : 'full')
    if (!ms) this.loudest = 0
    else if (ms >= CUT_IN_MS && this.loudest > LOUD && this.sounds) this.silence()
    const along = !this.held && !this.backIn && this.replies && !this.answers && ALONG.test(this.words.join(' '))
    if (along && now - this.voiceAt >= ALONG_OVER_MS) this.saidAlong()
    if (!this.silenced) return
    if (ms >= TALKS_MS && !along) this.cutIn()
    // A cough.
    else if (!this.goesOn) this.goOn()
  }

  /** A reply is going on, heard or silenced. */
  private get replies() {
    return this.sounds || this.silenced !== null
  }

  /** What he says now answers the reply, however short: it has asked, or is at its end. */
  private get answers() {
    const left = this.silenced ? this.silenced.left : this.mouth ? Infinity : (this.out?.seconds ?? Infinity)
    return this.asked || left < AT_ITS_END_S
  }

  private silence() {
    const { out } = this
    this.silenced = { left: this.mouth ? Infinity : out!.seconds }
    this.out = out!.rest(AGAIN_S * VOICE_RATE)
    this.outState = 'held'
    this.player.stop()
    out!.cutOff()
    this.low = false
    this.hooks.onVoice?.('cut')
  }

  /** What he said is not a turn. */
  private saidAlong() {
    if (this.endTimer) clearTimeout(this.endTimer)
    this.words = []
    this.ending = false
    this.hooks.onOpen?.('')
    this.goOn()
  }

  private goOn() {
    if (!this.silenced) return
    this.silenced = null
    this.hooks.onVoice?.('full')
    this.away ? this.playWhenFree() : this.play()
  }

  private cutIn() {
    this.cutOff()
    this.hooks.onCutIn()
  }

  // --- the reply

  private get goesOn(): boolean {
    const now = performance.now()
    return this.words.length > 0 || (now - this.voiceAt < WORDS_IN_MS && now - this.voiceFrom < NO_WORDS_MS)
  }

  /** The reply is heard, or is between two sentences. */
  private get sounds(): boolean {
    const { Playing, Buffering } = voiceLib().AudioPlayerStatus
    const { status } = this.player.state
    // After a cut the player still sends a tenth of a second of silence.
    return this.out !== null && !this.silenced && !this.away && ((this.mouth !== null && this.outState === 'playing') || status === Playing || status === Buffering)
  }

  private get holdLeft(): number {
    return this.liveAt && !this.heard.packets ? Math.max(0, this.liveAt + JOIN_HOLD_MS - Date.now()) : 0
  }

  private beginReply(): Mouth {
    const { AudioPlayerStatus } = voiceLib()
    // While he is away, or where it still waits for him, it is one with the last: he may have missed some of that.
    const goesOn = this.out?.reopen(this.away || this.outState === 'held') ?? false
    if (goesOn && this.away) this.outState = 'held'
    if (!goesOn) {
      this.out = new SoundOut(this.pace)
      this.outState = 'new'
    }
    const mouth = new Mouth(this.parts.voice, (sound) => {
      // The agent worked for so long between two sentences that the player gave up: on a new stream.
      if (this.outState === 'playing' && this.player.state.status === AudioPlayerStatus.Idle) {
        this.out!.cutOff()
        this.out = new SoundOut(this.pace)
        this.play()
      }
      this.out!.play(sound)
      if (this.outState === 'new') this.playWhenFree()
    })
    this.mouth = mouth
    return mouth
  }

  private playWhenFree(from = 0) {
    // The last sound of the reply before may still be playing, although all of it is handed over.
    const wait = () => this.away || (this.mouth !== null && !this.out?.seconds) || this.holdLeft > 0 || this.goesOn || performance.now() < from || this.player.state.status !== voiceLib().AudioPlayerStatus.Idle
    if (!wait()) return this.play()
    this.outState = 'held'
    const { out } = this
    const poll = setInterval(() => {
      // Silenced meanwhile, it is played by goOn.
      if (this.out === out && !this.silenced && wait()) return
      clearInterval(poll)
      if (this.out === out && !this.silenced) this.play()
    }, 20)
  }

  private play() {
    const { StreamType, createAudioResource } = voiceLib()
    this.outState = 'playing'
    this.waiting = false
    this.hooks.onSound()
    this.player.play(createAudioResource(this.out!, { inputType: StreamType.Opus }))
  }

  /** `heard`: it was said to its end. */
  say(sentence: string, heard?: () => void) {
    ;(this.mouth ?? this.beginReply()).say(sentence, () => {
      // He may answer before its last word is out.
      if (sentence.includes('?')) this.out!.mark(() => (this.asked = true), 0.5)
      if (heard) this.out!.mark(heard)
    })
  }

  /** Until it is said, or cut off. */
  async endReply() {
    const { mouth } = this
    if (!mouth) return
    await mouth.end()
    if (mouth.cancelled || this.mouth !== mouth) return
    this.mouth = null
    // It ends on silence, so that the last word fades and is not cut.
    this.out!.play(new Float32Array(VOICE_RATE * 0.24))
    this.out!.finish()
  }

  cutOff() {
    const { sounds } = this
    this.silenced = null
    this.mouth?.cancel()
    this.mouth = null
    const { out } = this
    this.out = null
    this.player.stop()
    out?.cutOff()
    this.low = false
    if (sounds) this.hooks.onVoice?.('cut')
  }
}
