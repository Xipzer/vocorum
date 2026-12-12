// The voice note recorder: one lifecycle, held here and nowhere else.
//
//   idle → starting → holding | locked → stopping → idle
//
// starting: a press was taken and the microphone is opening. holding: recording under a
// finger; release sends, sliding picks the lock or the bin. locked: recording hands-free
// until Send or the bin. stopping: asked to send, or the microphone gave out, and the last
// of the audio is still arriving.
//
// The recorder owns the stream, the MediaRecorder, the level meter, the clock and the pointer
// that holds it. Every way out goes through release(): cancel, send, a quick tap, an error,
// the microphone ending by itself and the composer leaving the page.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { hold } from './busy.ts'
import { layerOpen } from './layers.ts'
import { mark } from './perf.ts'
import type { Delivery } from './busy-contract.ts'
import type { recordVoice } from './voiceDraft.ts'

export type RecorderPhase = 'idle' | 'starting' | 'holding' | 'locked' | 'stopping'
/** Where a holding finger is: on the bar, over the lock or over the bin. */
export type HoldZone = 'hold' | 'lock' | 'trash'
/** `held`: a finger holds the recording, from the first touch, whether or
 *  not the microphone has opened yet: the lock and the bin are there, and the finger moves Send. */
export type RecorderView = { phase: RecorderPhase; zone: HoldZone; seconds: number; analyser: AnalyserNode | null; held: boolean }

export type RecorderEvents = {
  /** Asked to send: the whole recording. */
  onNote: (audio: Blob, nonce: string, delivery?: Delivery) => unknown
  /** The microphone or the recorder gave out: what was recorded until then, and why. Never a send. */
  onLost: (audio: Blob, reason: string, nonce: string) => unknown
  journal?: () => ReturnType<typeof recordVoice>
  /** A recording was dropped: the bin, Esc, a cancelled touch. */
  onDiscard: () => void
  /** A touch too short to be a hold. */
  onTap: () => void
  onError: (message: string) => void
  /** The bin's box, for a finger sliding onto it. */
  bin: () => DOMRect | undefined
  /** Enter sends a locked recording: the key, for its modifiers, just before the send. */
  onEnter?: (e: KeyboardEvent) => Delivery | undefined
}

type Point = { x: number; y: number }
type Press = { pointerId: number; pointerType: string; clientX: number; clientY: number; currentTarget: Element }
type Hold = { id: number; el: Element; at: number; from: Point; last: Point }
type Take = {
  stream: MediaStream; mime: string; chunks: Blob[]; media?: MediaRecorder; audio?: AudioContext
  end?: 'send' | 'cancel' | 'lost'; reason?: string; settled?: boolean; wait?: number
  journal?: ReturnType<typeof recordVoice>; events: RecorderEvents; delivery?: Delivery
}

const IDLE: RecorderView = { phase: 'idle', zone: 'hold', seconds: 0, analyser: null, held: false }
/** Reject accidental tap-to-send on release. Never delay feedback or microphone start. */
export const HOLD_MS = 300
const STOPPED = 'The microphone stopped.'

function pickMime() {
  for (const type of ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4']) if (MediaRecorder.isTypeSupported(type)) return type
  return ''
}

export class Recorder {
  private view = IDLE
  private listeners = new Set<() => void>()
  // The microphone request in flight. Dropped by release(): a microphone that opens after
  // that finds another attempt, or none, and is closed at once.
  private attempt: object | null = null
  private take: Take | null = null
  private hold: Hold | null = null
  private clock: number | undefined
  // A press began on Send while locked: its click sends.
  private armed = false

  private unbusy: (() => void) | null = null

  constructor(private events: () => RecorderEvents) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  read = () => this.view
  private show(next: Partial<RecorderView>) {
    const was = this.view.phase !== 'idle'
    this.view = { ...this.view, ...next }
    // The one place the app hears of a recording, so a restart for an update waits: from the
    // press, with the microphone still opening, until idle again, whichever way it ended.
    if (was !== (this.view.phase !== 'idle')) {
      this.unbusy?.()
      this.unbusy = was ? null : hold('recording')
    }
    for (const listener of this.listeners) listener()
  }

  /** A pointer went down on the mic, or on Send (the same element once recording). A finger
   *  holds; a mouse starts locked. */
  press(e: Press) {
    const { phase } = this.view
    if (phase === 'locked' || (phase === 'starting' && !this.hold)) this.armed = true
    // Anything else but idle: the microphone is opening, a finger already holds, or the last note is closing.
    if (phase !== 'idle') return
    // The press stays with the button wherever it is let go; the browser ends the capture then.
    e.currentTarget.setPointerCapture(e.pointerId)
    if (e.pointerType === 'mouse') return void this.open(null)
    const at = { x: e.clientX, y: e.clientY }
    void this.open({ id: e.pointerId, el: e.currentTarget, at: Date.now(), from: at, last: at })
  }

  /** The keyboard, the + menu or a screen reader: recording starts locked. */
  start() {
    if (this.view.phase === 'idle') void this.open(null)
  }

  move(e: Press) {
    const hold = this.hold
    if (hold?.id !== e.pointerId) return
    hold.last = { x: e.clientX, y: e.clientY }
    if (!this.view.held) return
    const zone = this.zone(hold)
    if (zone !== this.view.zone) this.show({ zone })
  }

  lift(e: Press) {
    const hold = this.hold
    if (hold?.id !== e.pointerId) return
    const zone = this.zone(hold)
    // An intentional slide is a lock or discard even before the tap guard ends.
    if (zone === 'hold' && Date.now() - hold.at < HOLD_MS) {
      this.stop('cancel')
      return this.events().onTap()
    }
    // Let go before the microphone opened: on the lock it records hands-free once it opens;
    // anywhere else there is nothing to send yet.
    if (this.view.phase === 'starting') {
      if (zone !== 'lock') {
        this.stop('cancel')
        if (zone !== 'trash') this.events().onError('The microphone was still opening. Nothing was recorded.')
        return
      }
      this.hold = null
      return this.show({ zone: 'hold', held: false })
    }
    if (this.view.phase !== 'holding') return this.stop('cancel')
    if (zone === 'lock') {
      this.hold = null
      mark('mic-lock')
      return this.show({ phase: 'locked', zone: 'hold', held: false })
    }
    if (zone === 'trash') mark('mic-cancel')
    if (zone === 'trash') this.cancel()
    else this.send()
  }

  /** The browser took the holding pointer away. */
  drop(e: Press) {
    if (this.hold?.id !== e.pointerId) return
    // System interruptions are not a deliberate slide to the bin.
    if (this.take && Date.now() - this.hold.at >= HOLD_MS) this.stop('lost', 'Recording was interrupted.')
    else this.cancel()
  }

  /** A click on Send. `detail` is 0 from the keyboard and 2 or more in a double click. The
   *  release that starts or locks a recording may also click: only a new press sends. */
  click(detail: number) {
    const armed = this.armed
    this.armed = false
    if (!this.hold && (detail === 0 || (armed && detail === 1))) this.send()
  }

  /** A hold on Send offered the ways to send (SendChoices.tsx): the click that ends it is not a send. */
  heldSend() {
    this.armed = false
  }

  send(delivery?: Delivery) {
    // There is no audio to send yet. Never carry an early click or its
    // modifiers forward to an arbitrary point in the eventual recording.
    if (this.view.phase === 'starting') return this.events().onError('Microphone still opening. Nothing sent. Try again when the red dot appears.')
    if (!this.take || (this.view.phase !== 'holding' && this.view.phase !== 'locked')) return
    // Resolve the reply and queue/fork choice at release, before the encoder
    // stops. An empty take has no state that the next recording can inherit.
    this.take.events = this.events()
    this.take.delivery = delivery
    this.stop('send')
  }

  leave() {
    if (this.take?.journal) this.stop('lost', 'Recording was interrupted.')
    else this.cancel()
  }

  /** Drop the recording, or a microphone that is still opening. A note already on its way is left alone. */
  cancel(notifyOpening = false) {
    const { phase } = this.view
    if (phase === 'idle' || phase === 'stopping') return
    this.stop('cancel')
    if (phase !== 'starting' || notifyOpening) this.events().onDiscard()
  }

  // The one teardown. After it nothing is live: no track, no recording MediaRecorder, no
  // AudioContext, no clock and no captured pointer.
  private release() {
    this.attempt = null
    this.armed = false
    window.clearInterval(this.clock)
    const take = this.take, hold = this.hold
    this.take = this.hold = null
    if (take) {
      try {
        if (take.media && take.media.state !== 'inactive') take.media.stop()
      } catch { /* already stopping */ }
      for (const track of take.stream.getTracks()) track.stop()
      void take.audio?.close().catch(() => {})
    }
    if (hold?.el.hasPointerCapture(hold.id)) hold.el.releasePointerCapture(hold.id)
  }

  private stop(end: 'send' | 'cancel' | 'lost', reason?: string) {
    const take = this.take
    if (take) {
      take.end = end
      take.reason = reason
    }
    this.release()
    if (end === 'cancel') void take?.journal?.finish()
    // Dropped, or the microphone never opened: nothing to wait for.
    if (!take?.media || end === 'cancel') return this.show(IDLE)
    this.show({ ...IDLE, phase: 'stopping' })
    // The recorder's `stop` event brings the last of the audio. Should it never come, use what arrived.
    take.wait = window.setTimeout(() => this.settle(take), 3000)
  }

  // The microphone went away (unplugged, taken by the system, permission withdrawn) or the
  // recorder failed.
  private lose(take: Take, reason: string) {
    if (this.take === take) this.stop('lost', reason)
  }

  // The MediaRecorder has stopped and handed over everything it had.
  private settle(take: Take) {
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
    this.show(IDLE)
    const audio = new Blob(take.chunks, { type: take.media?.mimeType || take.mime || 'audio/webm' })
    const { events, journal } = take
    // Stopped before the microphone delivered sound: only container framing.
    if (audio.size < 1024) {
      void journal?.finish()
      return events.onError(take.end === 'lost' ? `${take.reason} Nothing was recorded.` : 'Nothing was recorded. Check the microphone and try again.')
    }
    const save = async () => take.end === 'send' ? events.onNote(audio, journal?.nonce ?? '', take.delivery) : events.onLost(audio, take.reason ?? STOPPED, journal?.nonce ?? '')
    if (journal) void journal.finish(save)
    else void save()
  }

  private async open(hold: Hold | null) {
    const attempt = (this.attempt = {})
    this.hold = hold
    this.show({ ...IDLE, phase: 'starting', held: !!hold })
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (e) {
      if (this.attempt !== attempt) return
      this.stop('cancel')
      return this.unavailable(e)
    }
    // Let go, cancelled or gone from the page before the microphone opened.
    if (this.attempt !== attempt) return stream.getTracks().forEach((track) => track.stop())
    this.attempt = null
    const take: Take = (this.take = { stream, mime: pickMime(), chunks: [], events: this.events() })
    try {
      take.journal = take.events.journal?.()
      const media = (take.media = new MediaRecorder(stream, take.mime ? { mimeType: take.mime } : undefined))
      media.ondataavailable = (e) => {
        if (!e.data.size || take.end === 'cancel' || take.settled) return
        take.chunks.push(e.data)
        take.journal?.append(e.data)
      }
      media.onstop = () => this.settle(take)
      media.onerror = () => this.lose(take, 'The recording failed.')
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => this.lose(take, STOPPED))
      media.start(250)
    } catch (e) {
      this.stop('cancel')
      return this.unavailable(e)
    }
    // A live level meter while recording.
    let analyser: AnalyserNode | null = null
    try {
      const audio = (take.audio = new AudioContext())
      analyser = audio.createAnalyser()
      analyser.fftSize = 256
      audio.createMediaStreamSource(stream).connect(analyser)
      // Opened after an await: some browsers start it suspended.
      void audio.resume().catch(() => {})
    } catch {
      analyser = null
    }
    const started = Date.now()
    this.clock = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000)
      if (seconds !== this.view.seconds) this.show({ seconds })
    }, 200)
    this.show({ phase: this.hold ? 'holding' : 'locked', analyser, held: Boolean(this.hold) })
  }

  private unavailable(e: unknown) {
    this.events().onError(`Microphone unavailable: ${e instanceof Error ? e.message : String(e)}`)
  }

  // Where the finger is: from moves, since some browsers report 0,0 on release.
  // Up past the lock's middle locks; over the bin drops.
  private zone(hold: Hold): HoldZone {
    const bin = this.events().bin()
    if (bin && hold.last.x < bin.right + 16 && Math.abs(hold.last.y - (bin.top + bin.height / 2)) < 44) return 'trash'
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
  return !(at instanceof HTMLElement && (at.isContentEditable || at.matches('input, textarea, select')))
}

/** Leaving a chat closes the microphone and keeps an interrupted take in that chat. */
export function useRecorder(events: RecorderEvents) {
  const latest = useRef(events)
  latest.current = events
  const [recorder] = useState(() => new Recorder(() => latest.current))
  useEffect(() => () => recorder.leave(), [recorder])
  // Locked: Enter sends, Esc drops. Listening for as long as the composer is there, so no
  // key slips through between the microphone opening and the next paint.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { phase, held } = recorder.read()
      const opening = phase === 'starting' && !held
      if ((e.key !== 'Enter' && e.key !== 'Escape') || (phase !== 'locked' && !opening) || !keyIsForRecording(e)) return
      // Enter on a button of the bar is that button's: on the bin it discards.
      if (e.key === 'Enter' && e.target instanceof HTMLButtonElement && e.target.closest('.composer')) return
      e.preventDefault()
      if (e.key === 'Escape') {
        e.stopPropagation()
        recorder.cancel(true)
      } else if (!e.repeat) {
        recorder.send(latest.current.onEnter?.(e))
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [recorder])
  return [recorder, useSyncExternalStore(recorder.subscribe, recorder.read)] as const
}
