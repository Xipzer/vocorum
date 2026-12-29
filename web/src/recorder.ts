// The voice note recorder: one lifecycle, held here and nowhere else.
//
//   idle → starting → holding | locked → stopping → idle
//
// starting: a press was taken and the microphone is opening. holding: recording under a
// finger; release sends, sliding picks the lock or the bin. locked: recording hands-free
// until Send or the bin. stopping: asked to send, or the microphone gave out, and the last
// of the audio is still arriving.
//
// The recorder owns the microphone, the MediaRecorder, the level meter, the clock and the pointer
// that holds it. Every way out of a take goes through release(): cancel, send, a quick tap, an
// error, the microphone ending by itself and the composer leaving the page.
//
// The microphone outlives a take by a moment (WARM_MS), as Discord's does: on an iPhone the web
// view takes a second to open one (getUserMedia) and nearer two when it is asked again right after
// one closed, so a hold straight after the bin or a send began recording 1.8 to 2.4 s late
// (item 109). A press while it is still open records at once. It closes when that moment
// is over, when the microphone ends by itself, when the page is hidden and when the composer goes.
//
// A closed microphone is opened only once the press has been drawn: on an iPhone the system opens it
// on the page's main thread, and asked for in the press's own task it held that frame (the bar) for
// 750 ms, on every first hold after a pause (the device's stall log: one 753 ms frame, no
// script). The device's log times each opening and each press to recording (mic-open, mic-live-*).
//
// The iPhone and iPad app can open it off the page's thread and record by itself (app-mic.ts). Then
// there is no MediaRecorder and nothing to keep warm: a take is the app's, its pieces and its loudness
// come from there, and everything else here is the same.
//
// A phone call, an alarm, Siri or a call in this page takes the microphone for a while: the take rests (rest())
// and goes on by itself in the same note once it is given back. Only one that cannot go on ends.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { afterFrame } from './after-frame.ts'
import { hold } from './busy.ts'
import type { Packed } from './idb-blobs.ts'
import { appRecords, appTake, heardAs, micLive, micRest, type AppTake, type Ended } from './app-mic.ts'
import { layerOpen } from './layers.ts'
import { listen, mark, timed } from './perf.ts'
import { chosenInput, holdsMicrophone, noMicrophone, onCall } from './voice.ts'
import type { Going } from './busy-contract.ts'
import type { recordVoice } from './voiceDraft.ts'

export type RecorderPhase = 'idle' | 'starting' | 'holding' | 'locked' | 'stopping'
/** Where a holding finger is: on the bar, over the lock or over the bin. */
export type HoldZone = 'hold' | 'lock' | 'trash'
/** `held`: a finger holds the recording, from the first touch, whether or
 *  not the microphone has opened yet: the lock and the bin follow the holding finger.
 *  `level`: how loud about the last 100 ms were (RMS, 0 to 1).
 *  `rests`: something else has the microphone, and the take waits for it. */
export type RecorderView = { phase: RecorderPhase; zone: HoldZone; seconds: number; level: (() => number) | null; held: boolean; rests: boolean }

export type RecorderEvents = {
  /** Asked to send: the whole recording. */
  onNote: (audio: Blob, nonce: string, going: Going) => unknown
  /** The microphone or the recorder gave out: what was recorded until then, and why. Never a send. */
  onLost: (audio: Blob, reason: string, nonce: string) => unknown
  journal?: () => ReturnType<typeof recordVoice>
  /** A recording was dropped: the bin, Esc, a cancelled touch. `back`: it was long enough to be missed, and is here for
   *  an Undo; nothing on the device has it any more. */
  onDiscard: (back?: Dropped) => void
  /** A touch too short to be a hold. */
  onTap: () => void
  /** Asked to send, before the last of the audio is in: the note's nonce, how it goes and how
   *  long it is, so its row can show in the chat at once, sending (voice-outbox.ts). */
  onSending?: (nonce: string, going: Going, seconds: number) => void
  /** A hold, or a send, that ended before the microphone gave any sound: nothing to send, and
   *  nothing went wrong (a microphone that is slow to open, as on iPhone, is not a fault).
   *  `nonce`: the take's, when it had one, whose sending row then goes. */
  onEmpty: (nonce?: string) => void
  onError: (message: string) => void
  /** The holding finger came onto the lock or the bin, or was let go there before it was seen on it. */
  onZone?: (zone: HoldZone) => void
  /** The holding finger moved: how far from where it began, and the button it began on. */
  onSlide?: (dx: number, dy: number, el: Element) => void
  /** The bin's box, for a finger sliding onto it. */
  bin: () => DOMRect | undefined
  /** How it goes, asked at the moment of the send. `e`: the Enter that sent a locked one, for its modifiers. */
  going?: (e?: KeyboardEvent) => Going
}

/** `reason`: why it is not whole, when the app could not give the rest. */
export type Dropped = { nonce: string; seconds: number; audio: Promise<{ audio: Blob; reason?: string }> }

type Point = { x: number; y: number }
type Press = { pointerId: number; pointerType: string; clientX: number; clientY: number; currentTarget: Element; target: EventTarget }
type Finger = { pointerId: number; clientX: number; clientY: number }
/** `line`: how far left of where the finger began a slide cancels (zone), set once from the bin as it is
 *  first drawn under this hold. `off`: the finger is not listened for any more. */
type Hold = { id: number; el: Element; at: number; from: Point; last: Point; line?: number; off?: () => void }
// An open microphone, its level meter with it. The app's is open for one take, whose journal it has from the start.
type Mic = { stream?: MediaStream; audio: AudioContext | null; source: MediaStreamAudioSourceNode | null; level: (() => number) | null; dead: boolean; app?: { rec: AppTake; journal: ReturnType<typeof recordVoice>; take?: Take } }
type Take = {
  mic: Mic; mime: string; /** What it gave, where no journal has it. */ chunks: BlobPart[]; /** Bytes heard. */ size: number; media?: MediaRecorder; started: number
  end?: 'send' | 'cancel' | 'dropped' | 'lost'; reason?: string; settled?: boolean; wait?: number; whole?: boolean
  journal?: ReturnType<typeof recordVoice>; events: RecorderEvents; going?: Going; back?: (kept: { audio: Blob; reason?: string }) => void
  /** Where its sound goes when it is recorded from the sound graph (offGraph). */
  graph?: MediaStreamAudioDestinationNode
  /** What has its microphone now, since when it rests, and how long it did before. */
  takenBy: Set<Taker>; rested?: number; still: number; /** Calls are not followed any more. */ off?: () => void
}
/** `system`: the track fell silent, or the app says so. `call`: a call or a talk that began in this page. */
type Taker = 'system' | 'call'

const IDLE: RecorderView = { phase: 'idle', zone: 'hold', seconds: 0, level: null, held: false, rests: false }
/** Reject accidental tap-to-send on release. Never delay feedback or microphone start. */
export const HOLD_MS = 300
/** A dropped take shorter than this is a slip of the finger, with nothing in it to have back. */
const MISSED_MS = 2000
// How long a finger has held, and how long a take is, are counted on the page's own clock
// (performance.now), which only runs forward at its own pace. The wall clock is set by the device: one
// set forward under the finger (a network time correction) made a hold of a tap and a longer note of a
// short one.
const clock = () => performance.now()
/** How long the note is so far: the time it rested is not of it. */
const lengthOf = (take: Take) => (take.rested ?? clock()) - take.started - take.still
const STOPPED = 'The microphone stopped.'

const INTERRUPTED = 'Recording was interrupted.'
const FAILED = 'The recording failed.'
const endedBy = (why: Ended) => (why === 'call' || why === 'background' ? INTERRUPTED : why === 'failed' ? FAILED : STOPPED)
/** How far behind the app's word that the finger left the page's own may be. */
const LATE_MS = 250
/** How long the microphone stays open after a take, for the next press to record at once. */
export const WARM_MS = 2500

// The longest the page itself could not run while something was awaited (the system opening the
// microphone on the page's thread): the widest gap between its own turns, until asked.
function pageHeld() {
  let last = performance.now(), most = 0, timer = 0
  const turn = () => {
    const now = performance.now()
    most = Math.max(most, now - last)
    last = now
    timer = window.setTimeout(turn, 0)
  }
  timer = window.setTimeout(turn, 0)
  return () => {
    window.clearTimeout(timer)
    return Math.max(most, performance.now() - last)
  }
}

// WebKit on Linux, told by a microphone that names a sample rate of 0. Its recorder takes nothing from
// such a microphone every other time, cannot play back the AAC it writes, and hands over whole seconds
// only: there a take is recorded from the sound graph, as Opus, with a second of quiet after its last word.
const offGraph = (mic: Mic) => navigator.platform.startsWith('Linux') && mic.stream?.getAudioTracks()[0]?.getSettings().sampleRate === 0
const GRAPH_MIME = 'audio/mp4;codecs=opus'
const QUIET_MS = 1100

function pickMime() {
  for (const type of ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4']) if (MediaRecorder.isTypeSupported(type)) return type
  return ''
}

// A short interrupted take can contain actual low-rate audio even when it
// fits in the space normally occupied by container framing. Decode a copy;
// only the untouched original goes into recovery.
async function hasSamples(audio: Blob) {
  if (!audio.size) return false
  try {
    const decoder = new OfflineAudioContext(1, 1, 48000)
    return (await decoder.decodeAudioData(await audio.arrayBuffer())).length > 0
  } catch { return false }
}

export class Recorder {
  private view = IDLE
  private listeners = new Set<() => void>()
  // Each cold request belongs to one press. A later press must never inherit
  // an outstanding permission request from a cancelled one.
  private attempt: object | null = null
  private stopWaiting?: () => void
  // Open for this attempt, in a take, or warm between takes.
  private mic: Mic | null = null
  private cooling: number | undefined
  private take: Take | null = null
  private hold: Hold | null = null
  private clock: number | undefined
  // A click belongs to the state that received its press. A pending click
  // can end an empty attempt, never send the note that started under it.
  private armed: 'starting' | 'locked' | false = false
  private interruptedPress = false
  // When the press of the take being started came, and whether its microphone had to be opened.
  private pressed: { at: number; cold: boolean } | null = null

  private unbusy: (() => void) | null = null

  constructor(private events: () => RecorderEvents) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  read = () => this.view
  /** Seconds into the recording now; undefined while there is none. */
  at = () => (this.take && !this.take.end ? lengthOf(this.take) / 1000 : undefined)
  private show(next: Partial<RecorderView>) {
    const was = this.view.phase !== 'idle'
    this.view = { ...this.view, ...next }
    // The one place the app hears of a recording, so a restart for an update waits: from the
    // press, with the microphone still opening, until idle again, whichever way it ended.
    if (was !== (this.view.phase !== 'idle')) {
      this.unbusy?.()
      this.unbusy = was ? null : hold('recording')
    }
    // It is use of the app though nobody touches it: each second of it, and its end (notify.ts).
    if (was || this.view.phase !== 'idle') window.dispatchEvent(new Event('vocorum:recording'))
    for (const listener of this.listeners) listener()
  }

  /** A pointer went down on the mic. A finger holds; a mouse starts locked. */
  press(e: Press) {
    const { phase } = this.view
    // Anything else but idle: the microphone is opening, a finger already holds, or the last note is closing.
    if (phase !== 'idle') return
    // The press stays with the button wherever it is let go; the browser ends the capture then.
    e.currentTarget.setPointerCapture(e.pointerId)
    if (e.pointerType === 'mouse') return void this.open(null)
    const at = { x: e.clientX, y: e.clientY }
    const hold: Hold = { id: e.pointerId, el: e.currentTarget, at: clock(), from: at, last: at }
    hold.off = this.follow(hold, e)
    void this.open(hold)
  }

  // The finger is followed at the window, not at the button it holds: on an iPhone the page heard a
  // finger leave and the button did not, and the padlock stood over a recording nobody held. An end that nobody
  // heard leaves the take going on hands-free: it is neither sent nor dropped by itself.
  private follow(hold: Hold, e: Press) {
    const off = new AbortController(), heard = { capture: true, passive: true, signal: off.signal }
    const mine = (run: (e: PointerEvent) => void) => (e: PointerEvent) => { if (e.pointerId === hold.id) run(e) }
    listen(window, 'pointermove', mine((e) => this.move(e)), heard)
    window.addEventListener('pointerup', mine((e) => {
      // Told in the device's log: how long into the hold, when the lift did not come to the button.
      if (!hold.el.contains(e.target as Node)) timed('mic-lift-astray', clock() - hold.at, 0)
      this.lift(e)
    }), heard)
    window.addEventListener('pointercancel', mine((e) => this.drop(e)), heard)
    // The touch's own end, which comes to the node it began on even once that is out of the page (the glyph is).
    const ended = (e: TouchEvent) => {
      const { targetTouches, changedTouches: [t] } = e
      if (targetTouches.length || !t) return
      const at = { pointerId: hold.id, clientX: t.clientX, clientY: t.clientY }
      if (e.type === 'touchend') this.lift(at)
      else this.drop(at)
    }
    for (const type of ['touchend', 'touchcancel'] as const) listen(e.target, type, ended, heard)
    const gone = () => { if (this.hold === hold) this.handsFree() }
    // A new first finger: the one that held has left.
    window.addEventListener('pointerdown', (n) => { if (n.isPrimary && n.pointerType === e.pointerType && n.pointerId !== hold.id) gone() }, heard)
    // The app saw the last finger leave (Moves.swift). The page's own word of it may be a moment behind; one that
    // comes in the first moment of a hold is of the touch before.
    window.addEventListener('vocorum:native-move', (e) => {
      if ((e as CustomEvent).detail?.kind === 'touch' && clock() - hold.at > 50) window.setTimeout(gone, LATE_MS)
    }, heard)
    return () => off.abort()
  }

  // The finger is gone and the take goes on by itself, or will once the microphone has opened.
  private handsFree() {
    this.hold?.off?.()
    this.hold = null
    mark('mic-lock')
    this.show({ ...(this.view.phase === 'holding' && { phase: 'locked' }), zone: 'hold', held: false })
  }

  /** The keyboard, the + menu or a screen reader: recording starts locked. */
  start() {
    if (this.view.phase === 'idle') void this.open(null)
  }

  private move(e: Finger) {
    const hold = this.hold
    if (hold?.id !== e.pointerId) return
    hold.last = { x: e.clientX, y: e.clientY }
    if (!this.view.held) return
    const zone = this.zone(hold)
    if (zone !== this.view.zone) {
      this.show({ zone })
      if (zone !== 'hold') this.events().onZone?.(zone)
    }
    this.events().onSlide?.(e.clientX - hold.from.x, e.clientY - hold.from.y, hold.el)
  }

  private lift(e: Finger) {
    const hold = this.hold
    if (hold?.id !== e.pointerId) return
    // Where the finger let go, when the browser gives it: a page held up while the microphone
    // opens (iPhone) may take the slide's last moves only with the lift, and a slide onto the
    // lock must still lock. Some browsers say 0,0 there: the last move stands then.
    const moved = (e.clientX || e.clientY) && (hold.last.x !== e.clientX || hold.last.y !== e.clientY)
    if (moved) hold.last = { x: e.clientX, y: e.clientY }
    // A keyboard settling under a stationary finger is not a reversal out
    // of the red bin. A genuinely new final point still gets a fresh hit test.
    const zone = !moved && this.view.zone === 'trash' ? 'trash' : this.zone(hold)
    if (zone !== this.view.zone && zone !== 'hold') this.events().onZone?.(zone)
    // An intentional slide is a lock or discard even before the tap guard ends.
    if (zone === 'hold' && clock() - hold.at < HOLD_MS) {
      this.stop('cancel')
      return this.events().onTap()
    }
    // Let go before the microphone opened: on the lock it records hands-free once it opens;
    // anywhere else there is nothing to send, and nothing went wrong: no word of an error.
    if (this.view.phase === 'starting') {
      if (zone !== 'lock') {
        this.stop('cancel')
        if (zone !== 'trash') this.events().onEmpty()
        return
      }
      return this.handsFree()
    }
    if (this.view.phase !== 'holding') return this.stop('cancel')
    if (zone === 'lock') return this.handsFree()
    if (zone === 'trash') mark('mic-cancel')
    if (zone === 'trash') this.cancel()
    else this.send()
  }

  /** The browser took the holding pointer away. */
  private drop(e: Finger) {
    if (this.hold?.id !== e.pointerId) return
    this.lostFinger()
  }

  // The system took the holding finger's touch: no deliberate slide to the bin, and no send. It comes just before a phone
  // call takes the microphone, and the take can go on without a finger.
  private lostFinger() {
    if (this.take && this.hold && clock() - this.hold.at >= HOLD_MS) this.handsFree()
    else this.cancel()
  }

  pressSend(phase: RecorderPhase) {
    this.armed = !this.hold && phase === this.view.phase && (phase === 'starting' || phase === 'locked') ? phase : false
  }

  /** A click on Send. `detail` is 0 from the keyboard and 2 or more in a double click. The
   *  release that starts or locks a recording may also click: only a new press sends. */
  click(detail: number) {
    const armed = this.armed === this.view.phase
    this.armed = false
    // The browser can count the first deliberate tap after a stale lift as
    // click 2. Only accept it if a new press armed this same locked take.
    if (!this.hold && (detail === 0 || (armed && (detail === 1 || (this.interruptedPress && detail === 2))))) this.send()
  }

  /** A hold on Send offered the ways to send (SendChoices.tsx): the click that ends it is not a send. */
  heldSend() {
    this.armed = false
  }

  send(going?: Going) {
    // There is no audio to send yet: the take ends with nothing in it, as a short hold does.
    // Never carry an early click or its modifiers forward to an arbitrary point in the
    // eventual recording.
    if (this.view.phase === 'starting') {
      this.stop('cancel')
      return this.events().onEmpty()
    }
    const take = this.take
    if (!take || (this.view.phase !== 'holding' && this.view.phase !== 'locked')) return
    // Resolve the reply and queue/fork choice at release, before the encoder
    // stops. An empty take has no state that the next recording can inherit.
    take.events = this.events()
    take.going = going ??= take.events.going?.() ?? {}
    // The note is sent from this moment: its row shows now, before the encoder's last audio,
    // its storage and its analysis, under the nonce it will be sent with.
    if (take.journal) take.events.onSending?.(take.journal.nonce, going, lengthOf(take) / 1000)
    this.stop('send')
  }

  leave() {
    if (this.take?.journal) this.stop('lost', INTERRUPTED)
    else this.cancel()
    this.close()
  }

  // The shell can keep the original pointer's cancel and lift. A pending
  // grant or a late lift is not a new press. A held take goes on hands-free,
  // as one does that did not depend on that finger any more.
  interrupt() {
    // A live hands-free take survives, but a press on its Send button does
    // not. A compatibility click from the old lift is not a new decision.
    if (this.armed) this.interruptedPress = true
    this.armed = false
    if (this.hold || this.attempt) this.lostFinger()
    if (!this.take) this.close()
  }

  /** The page was hidden: a microphone kept warm between takes is closed. */
  cool() {
    if (!this.take && !this.attempt) this.close()
  }

  /** Drop the recording, or a microphone that is still opening. A note already on its way is left alone. */
  cancel(notifyOpening = false) {
    const { phase } = this.view
    if (phase === 'idle' || phase === 'stopping') return
    const take = this.take, seconds = take ? lengthOf(take) / 1000 : 0
    if (take?.journal && seconds * 1000 >= MISSED_MS && take.size >= 1024) {
      const audio = new Promise<{ audio: Blob; reason?: string }>((done) => { take.back = done })
      this.stop('dropped')
      return this.events().onDiscard({ nonce: take.journal.nonce, seconds, audio })
    }
    this.stop('cancel')
    if (phase !== 'starting' || notifyOpening) this.events().onDiscard()
  }

  // The one teardown of a take. After it nothing records: no recording MediaRecorder, no clock
  // and no captured pointer. The microphone stays open for WARM_MS when `warm` (a take ended as
  // asked), and is closed at once when it gave out.
  private release(warm = false) {
    this.stopWaiting?.()
    this.stopWaiting = undefined
    this.attempt = null
    this.pressed = null
    this.armed = false
    this.interruptedPress = false
    window.clearInterval(this.clock)
    const take = this.take, hold = this.hold
    this.take = this.hold = null
    if (take) {
      try {
        const media = take.media
        if (media && media.state !== 'inactive') {
          if (take.graph && warm && take.end !== 'cancel' && take.end !== 'dropped') {
            take.mic.source?.disconnect(take.graph)
            window.setTimeout(() => { if (media.state !== 'inactive') media.stop() }, QUIET_MS)
          } else media.stop()
        }
      } catch { /* already stopping */ }
      const app = take.mic.app?.rec
      if (app && take.end === 'cancel') app.cancel()
      else if (app) void app.stop().then((whole) => { take.whole = whole; void this.settle(take) })
    }
    hold?.off?.()
    if (hold?.el.hasPointerCapture(hold.id)) hold.el.releasePointerCapture(hold.id)
    if (warm) this.keepWarm()
    else this.close()
  }

  private keepWarm() {
    window.clearTimeout(this.cooling)
    if (this.mic?.stream && !this.mic.dead) this.cooling = window.setTimeout(() => this.cool(), WARM_MS)
    else this.close()
  }

  // The microphone closed: no live track and no AudioContext left.
  private close() {
    window.clearTimeout(this.cooling)
    const mic = this.mic
    this.mic = null
    if (!mic) return
    mic.dead = true
    // The app's closes with its take. One that was still opening is not wanted any more.
    if (mic.app && !mic.app.take) {
      mic.app.rec.cancel()
      void mic.app.journal.finish()
    }
    // The meter first, then the microphone under it: nothing is left reading a stopped track.
    mic.source?.disconnect()
    void mic.audio?.close().catch(() => {})
    for (const track of mic.stream?.getTracks() ?? []) track.stop()
  }

  // The microphone went away (unplugged, permission withdrawn).
  private ended(mic: Mic) {
    if (this.mic === mic && this.attempt) {
      this.stop('lost', STOPPED)
      return this.events().onError(STOPPED)
    }
    if (this.take?.mic === mic) this.lose(this.take, STOPPED)
    if (this.mic === mic) this.close()
  }

  private stop(end: NonNullable<Take['end']>, reason?: string) {
    const take = this.take
    if (take) {
      take.end = end
      take.reason = reason
    }
    take?.off?.()
    if (take?.rested !== undefined && end !== 'cancel') micRest({ s: end, ms: clock() - take.rested })
    // Only a started take may leave a warm microphone. A cancelled grant
    // waiting for unmute has never supplied live input, and one that rests has none to give.
    this.release(!!take && end !== 'lost' && take.rested === undefined)
    if (end === 'cancel') void take?.journal?.finish()
    // Dropped, or the microphone never opened: nothing to wait for.
    if (!(take?.media || take?.mic.app) || end === 'cancel') return this.show(IDLE)
    // One he dropped is over for him: the next may begin while its last audio still comes.
    this.show({ ...IDLE, phase: end === 'dropped' ? 'idle' : 'stopping' })
    // The recorder's `stop` event brings the last of the audio. Should it never come, use what arrived.
    if (take.media) take.wait = window.setTimeout(() => this.settle(take), 3000)
  }

  // Something else has the microphone, or has given it back. Meanwhile nothing is recorded, so the note is one piece with
  // no silence in it. Nobody holds a take that rests: the finger goes to the call, and its lift must not send.
  private rest(take: Take, by: Taker, on: boolean) {
    if (on) take.takenBy.add(by)
    else take.takenBy.delete(by)
    const rests = take.takenBy.size > 0
    if (this.take !== take || take.end || rests === (take.rested !== undefined)) return
    if (rests) {
      take.rested = clock()
      // What was said until now is stored first: the page may not be back from a call.
      if (take.media?.state === 'recording') {
        take.media.requestData()
        take.media.pause()
      }
      if (this.hold) this.handsFree()
    } else {
      const ms = clock() - take.rested!
      take.still += ms
      take.rested = undefined
      if (take.media?.state === 'paused') take.media.resume()
      micRest({ s: 'on', ms })
    }
    this.show({ rests })
  }

  // The microphone went away (unplugged, permission withdrawn) or the recorder failed.
  private lose(take: Take, reason: string) {
    if (this.take === take) this.stop('lost', reason)
  }

  // The MediaRecorder has stopped and handed over everything it had.
  private async settle(take: Take) {
    if (take.settled) return
    take.settled = true
    window.clearTimeout(take.wait)
    // Nobody asked it to stop: the browser does this when the last track ends.
    if (!take.end) {
      take.end = 'lost'
      take.reason = STOPPED
    }
    if (this.take === take) this.release()
    if (take.end === 'cancel') return
    if (take.end !== 'dropped') this.show(IDLE)
    const { events, journal } = take
    const audio = new Blob([...journal?.pieces ?? take.chunks], { type: take.media?.mimeType || take.mime || 'audio/webm' })
    const heard = take.whole && take.mic.app?.rec.heard()
    if (heard) heardAs.set(audio, heard)
    // The app has more of it than came here: it is not sent without its end. With next to nothing here, the
    // app's copy brings it back at the next start.
    if (take.mic.app && !take.whole) {
      if (take.end !== 'lost') take.reason = STOPPED
      if (take.end === 'send') take.end = 'lost'
      if (take.size < 1024) {
        void journal!.finish(async () => {})
        events.onEmpty(journal!.nonce)
        return events.onError(STOPPED)
      }
    }
    if (take.end === 'dropped') {
      void journal?.finish()
      return take.back?.({ audio, ...(take.reason && { reason: take.reason }) })
    }
    // Stopped before the microphone delivered sound: only container framing. A microphone or
    // recorder that failed says so; a take that only ended before the first sound arrived (a
    // short hold on a microphone slow to open, an interruption) goes without a word, as on
    // Discord: nothing went wrong, and the microphone is not to blame.
    if (take.size < 1024 && !(take.end === 'lost' && await hasSamples(audio))) {
      void journal?.finish()
      if (take.end === 'lost' && take.reason !== INTERRUPTED) return events.onError(`${take.reason} Nothing was recorded.`)
      return events.onEmpty(journal?.nonce)
    }
    const save = async () => take.end === 'send' ? events.onNote(audio, journal?.nonce ?? '', take.going ?? {}) : events.onLost(audio, take.reason ?? STOPPED, journal?.nonce ?? '')
    if (journal) void journal.finish(save)
    else void save()
  }

  private async open(hold: Hold | null) {
    const attempt = (this.attempt = {})
    this.hold = hold
    window.clearTimeout(this.cooling)
    const warm = Boolean(this.mic && !this.mic.dead)
    this.pressed = { at: performance.now(), cold: !warm }
    // A microphone still open from the last take records from the press itself.
    if (this.mic && !this.mic.dead) return this.whenLive(this.mic, attempt)
    this.show({ ...IDLE, phase: 'starting', held: !!hold })
    if (this.attempt !== attempt) return
    // While a call holds the microphone the app's would cut it off, and one he picked is the page's to open.
    if (appRecords() && !holdsMicrophone() && !chosenInput().deviceId && this.openApp(attempt)) return
    await this.openHere(attempt)
  }

  // The app opens it: nothing of that runs on the page's thread, so the press is drawn meanwhile.
  private openApp(attempt: object) {
    const journal = this.events().journal?.()
    if (!journal) return false
    const asked = performance.now(), busy = pageHeld()
    const app: Mic['app'] = { journal, rec: appTake(journal.nonce, journal.box, {
      live: (took) => {
        timed('mic-open', performance.now() - asked, 0)
        timed('mic-open-busy', busy(), 0)
        this.begin(mic, took)
      },
      rests: (on) => { if (app!.take) this.rest(app!.take, 'system', on) },
      piece: (sound) => { if (app!.take) this.heard(app!.take, sound) },
      ended: (why) => {
        if (app!.take) return this.lose(app!.take, endedBy(why))
        busy()
        if (this.mic !== mic) return
        this.mic = null
        void journal.finish()
        // Not to be had this way: he is still pressing, so the page opens it.
        if (why === 'busy' || why === 'failed' || why === 'silent') return void this.openHere(attempt)
        this.stop('cancel')
        if (why === 'denied' || why === 'none') this.unavailable(new DOMException('', why === 'denied' ? 'NotAllowedError' : 'NotFoundError'))
        else this.events().onEmpty()
      },
    }) }
    const mic: Mic = (this.mic = { audio: null, source: null, level: app.rec.level, dead: false, app })
    return true
  }

  private async openHere(attempt: object) {
    // The press is drawn first (the bar, its dot): the opening may hold the main thread.
    await afterFrame()
    if (this.attempt !== attempt) return
    let stream: MediaStream
    const asked = performance.now()
    const busy = pageHeld()
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: chosenInput() })
      timed('mic-open', performance.now() - asked, 0)
      timed('mic-open-busy', busy(), 0)
    } catch (e) {
      busy()
      if (this.attempt !== attempt) return
      this.stop('cancel')
      return this.unavailable(e)
    }
    // getUserMedia is not abortable. Retire a stale stream in its first
    // callback, without ever assigning it to the current recorder.
    if (this.attempt !== attempt) {
      for (const track of stream.getTracks()) track.stop()
      return
    }
    const mic: Mic = { stream, audio: null, source: null, level: null, dead: false }
    this.mic = mic
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => this.ended(mic))
      for (const type of ['mute', 'unmute'] as const) track.addEventListener(type, () => { if (this.take?.mic === mic) this.rest(this.take, 'system', track.muted) })
    }
    this.whenLive(mic, attempt)
  }

  // Permission can arrive before the track supplies media. Recording muted
  // frames would start the clock early and could send a silent take on lift.
  private whenLive(mic: Mic, attempt: object) {
    const track = mic.stream?.getAudioTracks()[0]
    if (!track || track.readyState === 'ended') return this.ended(mic)
    if (!track.muted) return this.begin(mic)
    this.show({ phase: 'starting', held: !!this.hold })
    const ready = () => {
      if (this.attempt !== attempt || this.mic !== mic || mic.dead || track.muted) return
      this.stopWaiting?.()
      this.stopWaiting = undefined
      this.begin(mic)
    }
    this.stopWaiting = () => track.removeEventListener('unmute', ready)
    track.addEventListener('unmute', ready)
  }

  private begin(mic: Mic, took?: Record<string, number>) {
    this.attempt = null
    if (this.pressed) {
      const at = this.pressed.at, s = this.pressed.cold ? 'cold' : 'warm', ms = performance.now() - at
      timed(`mic-live-${s}`, ms, 0)
      micLive({ s, at, ms, ...(took && { took }) })
    }
    this.pressed = null
    const take: Take = (this.take = { mic, mime: mic.app ? 'audio/mp4' : pickMime(), chunks: [], size: 0, events: this.events(), started: clock(), journal: mic.app?.journal, takenBy: new Set(), still: 0 })
    if (mic.app) mic.app.take = take
    else try {
      if (offGraph(mic)) {
        this.listen(mic)
        take.mime = GRAPH_MIME
        take.graph = mic.audio!.createMediaStreamDestination()
        mic.source!.connect(take.graph)
      }
      const media = (take.media = new MediaRecorder(take.graph?.stream ?? mic.stream!, take.mime ? { mimeType: take.mime } : undefined))
      media.ondataavailable = (e) => this.heard(take, e.data)
      media.onstop = () => this.settle(take)
      media.onerror = () => this.lose(take, FAILED)
      media.start(250)
      // Data events are queued. Start capture before the journal's storage
      // work and attach the journal in this same turn, before the first event.
      take.journal = take.events.journal?.()
      // The app hears by itself that the page has the microphone.
      take.off = onCall((on) => this.rest(take, 'call', on))
    } catch (e) {
      this.stop('cancel')
      return this.unavailable(e)
    }
    this.clock = window.setInterval(() => {
      const seconds = Math.floor(lengthOf(take) / 1000)
      if (seconds !== this.view.seconds) this.show({ seconds })
    }, 200)
    this.show({ ...IDLE, phase: this.hold ? 'holding' : 'locked', zone: this.view.zone, level: mic.level, held: Boolean(this.hold) })
    // Start capture and the journal immediately. Only the visual meter needs an AudioContext.
    // On a cold microphone its synchronous setup could steal the first frame of the slide.
    if (mic.audio) void mic.audio.resume().catch(() => {})
    else if (mic.stream) requestAnimationFrame(() => requestAnimationFrame(() => this.startMeter(take)))
  }

  // A piece of the sound. Anything after the end belongs to nobody.
  private heard(take: Take, sound: Blob | Packed) {
    const size = sound instanceof Blob ? sound.size : sound.bytes.byteLength
    if (!size || take.end === 'cancel' || take.settled) return
    take.size += size
    if (take.journal) take.journal.append(sound)
    else take.chunks.push(sound instanceof Blob ? sound : sound.bytes)
  }

  private startMeter(take: Take) {
    const { mic } = take
    if (this.take !== take || mic.dead) return
    const at = performance.now()
    try {
      this.listen(mic)
      timed('mic-meter', performance.now() - at)
      this.show({ level: mic.level })
    } catch {
      mic.level = null
    }
  }

  // The microphone's sound graph: the meter, and what offGraph records.
  private listen(mic: Mic) {
    if (mic.audio) return
    const audio = (mic.audio = new AudioContext())
    const analyser = audio.createAnalyser()
    // About the last 100ms of sound (4096 samples at 44.1 or 48 kHz): the live strip takes one
    // level per 100ms, of all of it and not of a 5ms glimpse (Composer.tsx Wave).
    analyser.fftSize = 4096
    mic.source = audio.createMediaStreamSource(mic.stream!)
    mic.source.connect(analyser)
    const data = new Float32Array(analyser.fftSize)
    mic.level = () => {
      analyser.getFloatTimeDomainData(data)
      return Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length)
    }
    void audio.resume().catch(() => {})
  }

  private unavailable(e: unknown) {
    this.events().onError(`Microphone unavailable: ${noMicrophone(e)}`)
  }

  // Where the finger is: from moves, since some browsers report 0,0 on release.
  /** How far left of where the finger began a slide cancels this hold, once the bin has been drawn. */
  cancelLine() {
    const hold = this.hold
    if (!hold) return undefined
    if (hold.line === undefined) {
      const bin = this.events().bin()
      if (bin) hold.line = Math.max(1, hold.from.x - (bin.right + 16))
    }
    return hold.line
  }

  // Left past a line measured from where the finger began cancels, at any height: the line is the bin's
  // edge as drawn under this hold (16 px past it), read once and then fixed, so neither a finger that
  // drifts up or down nor a box that moves under it (a keyboard going) turns a cancel into a send (before,
  // a slide left lifted beside the bin's new place and sent). Past the line and up too, it cancels.
  // Else up past the lock's middle locks.
  private zone(hold: Hold): HoldZone {
    const line = this.cancelLine()
    if (line !== undefined && hold.from.x - hold.last.x >= line) return 'trash'
    return hold.from.y - hold.last.y >= 72 ? 'lock' : 'hold'
  }
}

// Whether Enter or Esc is meant for a locked recording: nothing is open over the chat, and the
// key was not typed into a field (search, a message being edited, another split's box). The
// message box itself is not on the page while recording.
function keyIsForRecording(e: KeyboardEvent) {
  // A popout (Threads, Pinned, Inbox) is not a layer over the app, but Esc is still its own.
  if (layerOpen() || document.querySelector('.side-panel.popout')) return false
  const at = e.target
  // The message field kept under a recording (Composer: it holds the keyboard) types nothing then.
  if (at instanceof HTMLElement && at.dataset.recording !== undefined) return true
  return !(at instanceof HTMLElement && (at.isContentEditable || at.matches('input, textarea, select')))
}

/** Leaving a chat closes the microphone and keeps an interrupted take in that chat. */
export function useRecorder(events: RecorderEvents) {
  const latest = useRef(events)
  latest.current = events
  const [recorder] = useState(() => new Recorder(() => latest.current))
  useEffect(() => () => recorder.leave(), [recorder])
  // Backgrounding interrupts a hold. On some shells the first notification
  // is resume itself, with no intervening pointercancel or visibility event.
  useEffect(() => {
    const gone = () => recorder.interrupt()
    const hidden = () => document.visibilityState === 'hidden' && gone()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', gone)
    window.addEventListener('vocorum:resumed', gone)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', gone)
      window.removeEventListener('vocorum:resumed', gone)
    }
  }, [recorder])
  // Locked: Enter sends, Esc drops. Listening for as long as the composer is there, so no
  // key slips through between the microphone opening and the next paint.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { phase, held } = recorder.read()
      const opening = phase === 'starting' && !held
      if ((e.key !== 'Enter' && e.key !== 'Escape') || (phase !== 'locked' && !opening) || !keyIsForRecording(e)) return
      // Enter on a button of the bar is that button's: on the bin it discards. Send is what the microphone became under the press
      // that began it: there the keys held with Enter say how it goes, as anywhere else.
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && e.target.closest('.composer') && !e.target.matches('.mic')) return
      e.preventDefault()
      // The box under it hears no more of this press: the recording is over by then, and it would send what is half written.
      e.stopPropagation()
      if (e.key === 'Escape') {
        recorder.cancel(true)
      } else if (!e.repeat) {
        recorder.send(latest.current.going?.(e))
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recorder])
  return [recorder, useSyncExternalStore(recorder.subscribe, recorder.read)] as const
}
