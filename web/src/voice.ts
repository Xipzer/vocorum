// Voice channels: joining one opens a WebSocket to the hub that carries Opus both ways
// (WebCodecs; plain PCM where the browser has no Opus encoder or decoder). Everyone else's
// audio is mixed in Web Audio and played through one <audio> element, so the browser's echo
// cancellation hears it and the output device can be chosen.

import { useSyncExternalStore } from 'react'
import { afterFrame } from './after-frame.ts'
import { hold } from './busy.ts'
import { asksToLeaveCall, inWindow } from './hubs/hubs.ts'
import { writer } from './input-owner.ts'
import { native, nativeVoiceSocket } from './native.ts'
import { Kept, lineName, NEXT_TRY_MS, SILENCE, TRIES_MS, TRY_MS, watch } from './voice-line.ts'
import { cutPlayout, droppedInApp, FADE, newPlayout, playFrame, turnDown, type Gap, type Playout, type PlayoutStats } from './playout.ts'
import { fromOtherWindow } from './other-window.ts'

export type NoiseMode = 'standard' | 'none'
export type VoiceUi = {
  channelId: string | null
  status: 'idle' | 'connecting' | 'connected'
  error: string | null
  mute: boolean
  deaf: boolean
  // Who is speaking now, this device included (by user id).
  speaking: Record<string, boolean>
  noise: NoiseMode
  output: string
  // The microphone he chose on this device; empty is the system's own.
  input: string
  // The microphone or its capture pipeline is unavailable for this call.
  listenOnly: boolean
  // Connection time in epoch milliseconds, for comparing with dated history.
  since: number | null
  // The same moment on the page's clock, for how long the call has gone (while `since` is set).
  elapsedSince: number
  // A talk room: the call is with a thread's agent (the hub's Talk bot), not a voice channel.
  talk: boolean
  // A call to a person in a direct message (friends/dm-calls.ts): as a talk, it opens with the mic live.
  person: boolean
  // Why the last talk or call to a person ended, when the hub or the network ended it and not he (Talk.tsx shows it until
  // he dismisses it or starts another call).
  talkEnded: string | null
  // What he has said that is not sent yet, as the agent hears it, and whether he holds it open. Null while there is nothing.
  open: { text: string; held: boolean } | null
  // Someone in this call tells it (a talk's bot, or a bot in the voice room that can).
  opens: boolean
  // Whether the agent hears him yet: until then what he says is kept (`soon`, `opens` as the call has just begun), or lost (`not`).
  hears: 'yes' | 'opens' | 'soon' | 'not'
  // How fast the agent talks to him: his speed, the speed while he holds, and whether he holds
  // one. Null until the hub says that this agent's can be changed, so no control shows before.
  speed: { rate: number; holdRate: number; hold: boolean } | null
}

// Read where there is a page (the store, which ends a call on an account change, is also loaded in Node).
const saved = (key: string, fallback: string) => (typeof localStorage === 'undefined' ? null : localStorage.getItem(`voice:${key}`)) ?? fallback
// Muted until he unmutes, as Discord's bar shows before any call, and so into a voice
// channel. A talk with an agent opens live instead (join), and leaving it comes back to this.
const savedMute = () => saved('mute', '1') === '1'
let ui: VoiceUi = {
  channelId: null,
  status: 'idle',
  error: null,
  mute: savedMute(),
  deaf: saved('deaf', '0') === '1',
  speaking: {},
  noise: saved('noise', 'standard') as NoiseMode,
  output: saved('output', ''),
  input: saved('input', ''),
  listenOnly: false,
  since: null,
  elapsedSince: 0,
  talk: false,
  person: false,
  talkEnded: null,
  open: null,
  opens: false,
  hears: 'yes',
  speed: null,
}
const listeners = new Set<() => void>()
let releaseCall: (() => void) | undefined
const set = (patch: Partial<VoiceUi>) => {
  ui = { ...ui, ...patch }
  if (ui.status === 'idle') {
    releaseCall?.()
    releaseCall = undefined
  } else releaseCall ??= hold('call')
  for (const l of listeners) l()
}
const tell = () => set({})
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l))
export const useVoice = () => useSyncExternalStore(subscribe, () => ui)
/** The room he is in or joining; a thread's talk is none. */
export const useRoom = () => useSyncExternalStore(subscribe, () => ui.status === 'idle' || ui.talk ? null : ui.channelId)
/** Tells as a call or a talk begins in this page, and as it is over. */
export function onCall(fn: (on: boolean) => void) {
  let on = ui.status !== 'idle'
  return subscribe(() => { if (on !== (ui.status !== 'idle')) fn(on = !on) })
}
// The rail follows the connection, not each change of speaker or volume.
export const useCallChannel = () => useSyncExternalStore(subscribe, () => ui.status === 'connected' ? ui.channelId : null)

const hasEncoder = typeof window !== 'undefined' && 'AudioEncoder' in window
const hasDecoder = typeof window !== 'undefined' && 'AudioDecoder' in window
const SPEAKING_LEVEL = 0.02

type Peer = { decoder: AudioDecoder | null; playout: Playout; out: GainNode; analyser: AnalyserNode | null }
type Session = {
  // Replaced when the line broke and is there again.
  ws: WebSocket
  // Of a talk: what the hub has not of him, how many frames of the voice came on this line, and how many of them he heard before
  // some came too late to be played.
  unsent: Kept | null
  came: number
  played: number
  heard: number | null
  again?: ReturnType<typeof setTimeout>
  // The hub knows of lines.
  knows?: true
  // Until then a line that broke shows nothing: it is mostly back before.
  quiet?: ReturnType<typeof setTimeout>
  // Whether he holds, as the hub was told on this line or the one before.
  held?: boolean
  // Ends what looks after the line, and the next try for one.
  line: AbortController
  ctx: AudioContext
  mix: GainNode
  player: HTMLAudioElement
  // Ends what keeps the audio running (wakeAudio) when the call's output stops.
  audio: AbortController
  stream: MediaStream | null
  retrying?: boolean
  inputWatch?: AbortController
  source: MediaStreamAudioSourceNode | null
  capture: AudioWorkletNode | null
  encoder: AudioEncoder | null
  peers: Map<string, Peer>
  timestamp: number
  quietFrames: number
  meId: string
  // Something else has the microphone (a phone call, an alarm, Siri), and whether his open sentence was kept for that.
  rests?: boolean
  kept?: boolean
}
let session: Session | null = null
// A permission prompt can outlive a leave and rejoin, even to the same room.
type Output = Pick<Session, 'ctx' | 'player' | 'audio'>
let pending: { output?: Output } | null = null
type Closed = Pick<CloseEvent, 'code' | 'reason'>
// So long into a call that the agent does not hear him yet is part of connecting.
const HEARS_WITHIN_MS = 1000
// As long as any other question to the hub may take.
const OPEN_MS = 15_000
// Why the hub ended the call.
const CLOSED: Record<number, string> = {
  4000: 'You joined voice on another device or channel, so this one left.',
  4003: 'You no longer have access to this voice channel.',
}
/** The line broke, and nobody ended the call: he, the hub or the app says so with a word of its own. */
const broken = (code: number) => code !== 1000 && code !== 1008 && code < 4000
const QUIET_MS = 2000
// So long after it is back, what stood there before may be said again: who speaks.
const SAID_AGAIN_MS = 600
// The ring is off after 15 frames of quiet, and with it the sound.
const PAUSED_FRAMES = 20
// A hub that knows of lines says at once what it had of the last one.
const OLD_HUB_MS = 2000
// Why a talk ended, in a thread's words: the hub's own reason where it gave one.
function talkClosed(e: Closed, opened: boolean): string | null {
  if (e.code === 1000) return null
  if (e.code === 4000) return 'You started a call or a talk on another device, so this talk ended.'
  if (e.reason) return `${e.reason.replace(/\.$/, '')}. The talk ended.`
  if (e.code === 4003) return 'You no longer have access to this thread, so the talk ended.'
  // Refused before it opened (someone else is talking in the thread) or never reached.
  if (!opened) return 'The talk could not start. Someone may be talking here already, or the hub is away.'
  return 'The connection to the hub was lost, so the talk ended.'
}

// The same of a call to a person.
function callClosed(e: Closed, opened: boolean): string | null {
  if (e.code === 1000) return null
  if (e.code === 4000) return 'You joined a call on another device, so this one ended.'
  if (e.code === 4003) return 'You can no longer call this person.'
  return opened ? 'The connection to the hub was lost, so the call ended.' : 'The call could not start. Try again.'
}

// On hold the microphone is off and his sentence stays open: nothing is sent until he goes on and ends it. However
// the hold ends else (he stops, the line drops, the app is closed), his words go into the message box of the thread or
// the room, or into `box` (Talk.tsx).
let heldBox: string | null = null
let mutedBefore = false
export function setHold(on: boolean, box?: string, to = { mute: on, deaf: on && ui.deaf }) {
  // While the line is away it is this page's own, and the hub is told once it is back.
  const there = session?.ws.readyState === WebSocket.OPEN
  if (!session || !ui.open || ui.open.held === on || !(there || session.unsent?.waits)) return
  if (on) {
    heldBox = box ?? ui.channelId
    mutedBefore = ui.mute
  }
  set({ open: { ...ui.open, held: on }, ...to })
  session.mix.gain.value = ui.deaf ? 0 : 1
  keepHeld()
  if (there) tellHeld(session)
  tellMute()
}
function tellHeld(s: Session) {
  const on = Boolean(ui.open?.held)
  if (on || s.held) s.ws.send(JSON.stringify({ op: 'keep', on }))
  s.held = on
}
// Every window reads the same storage: the page of the hold keeps a lock for as long as it runs, which the browser lets
// go of when the page is gone, and the others touch the words only behind it.
const heldKey = () => `held:${writer()}`
let letGo: (() => void) | null = null
function keepHeld() {
  const key = heldKey()
  if (ui.open?.held && !letGo) {
    const over = new Promise<void>((resolve) => (letGo = resolve))
    void navigator.locks?.request(key, () => over).catch(() => {})
  }
  try {
    if (!ui.open?.held) localStorage.removeItem(key)
  } catch { /* there is no storage */ }
  if (ui.open?.held && heldBox) keepWords(heldBox, ui.open.text)
  if (!ui.open?.held) release()
}
function keepWords(channelId: string, text: string) {
  try { localStorage.setItem(heldKey(), JSON.stringify({ channelId, text })) } catch { /* no room: this page has it */ }
}
function release() {
  letGo?.()
  letGo = null
}
/** The words of a hold that is over without him going on. Given once, and not while another window holds them. */
export async function heldWords(): Promise<{ channelId: string; text: string } | null> {
  const key = heldKey()
  const take = () => {
    try {
      const kept = key === heldKey() && !ui.open?.held ? localStorage.getItem(key) : null
      if (kept) localStorage.removeItem(key)
      return kept && JSON.parse(kept)
    } catch { return null }
  }
  if (!letGo && navigator.locks) return navigator.locks.request(key, take)
  const words = take()
  release()
  return words
}

function sendState() {
  // What was kept goes first: of one who is muted the hub takes nothing.
  if (session?.ws.readyState === WebSocket.OPEN && !session.unsent?.late) session.ws.send(JSON.stringify({ op: 'state', self_mute: ui.mute || ui.listenOnly || (!ui.talk && Boolean(session.rests)), self_deaf: ui.deaf }))
}

// In a talk, muting says "that is all" (src/talk/loop.ts mute), and Hold mutes in any call: the sound of his last word
// is still on its way through the microphone and the encoder as he presses, and goes out before the word that he is muted.
const LAST_SOUND_MS = 120
let soundUntil = 0
const silent = () => ui.listenOnly || (ui.mute && performance.now() >= soundUntil)
function tellMute() {
  soundUntil = (ui.talk || ui.open?.held) && ui.mute && session?.capture ? performance.now() + LAST_SOUND_MS : 0
  if (soundUntil) setTimeout(lastSoundIsOut, LAST_SOUND_MS)
  else sendState()
}
// Asked with each piece of sound as well: in a page out of sight a timer comes up to a second late.
function lastSoundIsOut() {
  if (!soundUntil || performance.now() < soundUntil) return
  soundUntil = 0
  sendState()
}

// For drawing live sound: one person's audio as it plays on this device, and this device's
// own microphone level (0 to 1; 0 while muted or not capturing). Null until their audio arrives.
export function analyser(userId: string): AnalyserNode | null {
  const peer = session?.peers.get(userId)
  if (!session || !peer) return null
  if (!peer.analyser) {
    peer.analyser = session.ctx.createAnalyser()
    peer.analyser.fftSize = 256
    peer.analyser.smoothingTimeConstant = 0.7
    peer.out.connect(peer.analyser)
  }
  return peer.analyser
}
// How each speaker's playout coped with audio that came faster than real time (by user id), for
// reading from the console or a test: frames let go, times the bound was hit, the most that waited.
export const playoutStats = (): Record<string, PlayoutStats> =>
  Object.fromEntries([...(session?.peers ?? [])].map(([id, peer]) => [id, { ...peer.playout.stats }]))
let mic = 0
export const micLevel = () => (session?.capture && !ui.mute && !ui.listenOnly ? mic : 0)

// Hold to talk while muted: the microphone is on while the mic is held, and off again when it is let
// go (wherever, and also when the call or the page goes first). A hold is never kept: muted stays
// this device's choice (voice:mute), for this call and the next.
let held = false
export function holdTalk(down: boolean) {
  if (down) {
    if (!ui.mute || ui.listenOnly || held || ui.status === 'idle') return
    // On hold it only resumes: letting go must not send.
    if (ui.open?.held) return setHold(false)
    held = true
    set({ mute: false })
  } else {
    if (!held) return
    held = false
    set({ mute: true })
  }
  tellMute()
}

// In a talk he may still read: what stands on the screen as he touches the messages is told to the hub, so that the
// agent does not repeat it aloud (src/voice.ts hasRead). An open thread alone says nothing: it may be in his pocket.
let looks = 0
function looked(e: Event) {
  if (looks || !ui.talk || !(e.target instanceof Element)) return
  const list = e.target.closest('.chat-history')
  if (!list) return
  // Once where he touched it, and once where a throw of the list has come to rest.
  const tell = () => {
    const ws = session?.ws
    if (!ui.talk || ws?.readyState !== WebSocket.OPEN) return
    const { top, bottom } = list.getBoundingClientRect()
    const ids = [...list.querySelectorAll('[id^="m-"][data-agent]')].filter((row) => { const r = row.getBoundingClientRect(); return r.bottom > top && r.top < bottom }).map((row) => row.id.slice(2))
    if (ids.length) ws.send(JSON.stringify({ op: 'seen', ids: ids.slice(-100) }))
  }
  looks = window.setTimeout(() => {
    tell()
    looks = window.setTimeout(() => { looks = 0; tell() }, 1200)
  }, 300)
}
if (typeof document !== 'undefined') for (const on of ['pointerdown', 'touchmove', 'wheel']) document.addEventListener(on, looked, { capture: true, passive: true })

// What he pressed last, until the hub says it back: its word on the press before is old.
let pressed: number | null = null
// Pressed while the line was gone, or just before: the hub is told once the new line knows of a speed.
let untold = false
// His speed for the agent's voice, kept by the hub for every device of his.
export function setSpeed(rate: number) {
  if (!ui.speed || !session) return
  pressed = rate
  if (session.ws.readyState === WebSocket.OPEN && !untold) session.ws.send(JSON.stringify({ op: 'speed', rate }))
  set({ speed: { ...ui.speed, rate } })
}

// Faster while held: on when the button is held, off the moment it is let go (or the call goes first).
export function holdSpeed(on: boolean) {
  if (!ui.speed || ui.speed.hold === on || session?.ws.readyState !== WebSocket.OPEN) return
  session.ws.send(JSON.stringify({ op: 'hold', on }))
  set({ speed: { ...ui.speed, hold: on } })
}

export function setMute(mute: boolean) {
  // Also from the headset or the lock screen: unmuted, he goes on.
  if (!mute && ui.open?.held) return setHold(false)
  held = false
  // In a call to a person it is of that call alone: pressed twice there, the next voice channel would open live.
  if (!ui.person) localStorage.setItem('voice:mute', mute ? '1' : '0')
  // Unmuting while deafened undeafens too, as in Discord.
  set({ mute, ...(!mute && ui.deaf && { deaf: false }) })
  if (!mute) localStorage.setItem('voice:deaf', '0')
  if (session) session.mix.gain.value = ui.deaf ? 0 : 1
  tellMute()
}

export function setDeaf(deaf: boolean) {
  localStorage.setItem('voice:deaf', deaf ? '1' : '0')
  set({ deaf })
  if (session) session.mix.gain.value = deaf ? 0 : 1
  sendState()
}

// The bar's buttons and their keys. With no microphone there is nothing to unmute.
export const toggleMute = () => { if (!ui.listenOnly) setMute(!ui.mute) }
export const toggleDeaf = () => setDeaf(!ui.deaf)

export async function setNoise(noise: NoiseMode) {
  localStorage.setItem('voice:noise', noise)
  set({ noise })
  const track = session?.stream?.getAudioTracks()[0]
  await track?.applyConstraints({ noiseSuppression: noise === 'standard', echoCancellation: true, autoGainControl: true }).catch(() => {})
}

export const canPickOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype
export async function setOutput(deviceId: string) {
  localStorage.setItem('voice:output', deviceId)
  set({ output: deviceId })
  if (session) await soundsFrom(session.player, deviceId)
}
const soundsFrom = async (player: HTMLAudioElement, id: string) => { await (player as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.(id).catch(() => {}) }
/** The speaker he chose, and the system's own while that one is not there: pulled out in a call, it took the sound with it. */
function keepsSounding(player: HTMLAudioElement, signal: AbortSignal) {
  // What he chose may not be there as the call begins: then it already sounds from the system's.
  let from = ''
  navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
    if (!ui.output || !canPickOutput) return
    const there = (await outputs()).some((o) => o.id === ui.output) ? ui.output : ''
    if (signal.aborted || (there === from && there === ui.output)) return
    from = there
    await soundsFrom(player, there)
  }, { signal })
}
export async function outputs() {
  return canPickOutput ? devicesOf('audiooutput', 'Speaker') : [SYSTEM_DEVICE]
}
export const inputs = () => devicesOf('audioinput', 'Microphone')
const SYSTEM_DEVICE = { id: 'default', label: 'System default' }
async function devicesOf(kind: MediaDeviceKind, name: string) {
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])
  // Before permission the browser can report several anonymous devices.
  // Never ask for microphone access just to populate a list.
  const found = (devices ?? []).filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default')
  return [SYSTEM_DEVICE, ...found.map((d, i) => ({ id: d.deviceId, label: d.label || `${name} ${i + 1}` }))]
}

function stopCapture(s: Session) {
  s.inputWatch?.abort()
  s.inputWatch = undefined
  s.stream?.getTracks().forEach((t) => t.stop())
  s.stream = null
  s.source?.disconnect()
  s.source = null
  if (s.capture) {
    s.capture.onprocessorerror = null
    s.capture.port.onmessage = null
    s.capture.port.close()
    s.capture.disconnect()
    s.capture = null
  }
  if (s.encoder && s.encoder.state !== 'closed') s.encoder.close()
  s.encoder = null
}

function captureFailed(s: Session) {
  if (session !== s || !s.stream) return
  stopCapture(s)
  set({ listenOnly: true, error: listening('The microphone stopped.'), speaking: { ...ui.speaking, [s.meId]: false } })
  sendState() // If still connecting, onopen sends the same effective mute.
}

function stopOutput({ player, ctx, audio }: Output) {
  audio.abort()
  player.pause()
  const output = player.srcObject
  if (output && 'getTracks' in output) output.getTracks().forEach(track => track.stop())
  player.srcObject = null
  void ctx.close()
}

// The hub said it restarts: it is expected back by then (hub-away.ts). What opens the room again when it is, or a network.
let hubBackBy = 0
let awaited: (() => void) | null = null
export function hubRestarts(backWithin: number) {
  hubBackBy = performance.now() + backWithin
}
export function hubIsBack() {
  hubBackBy = 0
  awaited?.()
}
let doubted: (() => void) | null = null
if (typeof window !== 'undefined') window.addEventListener('online', () => (awaited ?? doubted)?.())

let over: number | null = null
/** Ms since a talk or call in this page ended, 0 while one goes on; null: there was none. */
export const sinceCall = () => (session || pending ? 0 : over === null ? null : performance.now() - over)

export function leave() {
  awaited = doubted = null
  if (session || pending) over = performance.now()
  if (pending?.output) stopOutput(pending.output)
  pending = null
  const s = session
  session = null
  if (s) {
    s.line.abort()
    s.unsent?.stop()
    clearTimeout(s.again)
    clearTimeout(s.quiet)
    s.ws.onclose = null
    s.ws.close()
    stopCapture(s)
    for (const p of s.peers.values()) if (p.decoder?.state !== 'closed') p.decoder?.close()
    stopOutput(s)
  }
  // A hold the call ends first: muted again, as he left it. A talk opened live: the bar goes back
  // to this device's own choice, and so after Hold.
  const mute = ui.talk || ui.person || ui.open?.held ? savedMute() : held || ui.mute
  held = false
  set({ channelId: null, status: 'idle', error: null, speaking: {}, listenOnly: false, since: null, open: null, opens: false, talk: false, person: false, mute })
  background(null)
  pressed = null
  untold = false
  if (ui.speed) set({ speed: null })
}

// A talk room goes on with the screen off or the app in the background where the platform lets it:
// the lock screen and headset show it with a Stop (Media Session), and the screen stays on while the
// page is shown (Screen Wake Lock), so a phone on the table keeps listening. A browser tab on a phone
// that is put away is stopped by the system; the Vocorum app holds the socket itself.
let wake: { lock: Promise<WakeLockSentinel | null>; visible: () => void } | null = null
function background(title: string | null) {
  const media = typeof navigator !== 'undefined' ? navigator.mediaSession : undefined
  if (wake) {
    document.removeEventListener('visibilitychange', wake.visible)
    void wake.lock.then((l) => l?.release()).catch(() => {})
    wake = null
  }
  if (!title) {
    if (media) {
      media.metadata = null
      for (const action of ['stop', 'pause'] as const) try { media.setActionHandler(action, null) } catch { /* not offered */ }
    }
    return
  }
  if (media && typeof MediaMetadata !== 'undefined') {
    media.metadata = new MediaMetadata({ title, artist: 'Talking in Vocorum' })
    // Stop ends the talk. Pause (a headset's press, some interruptions) only mutes: it is easily sent.
    try { media.setActionHandler('stop', () => leave()) } catch { /* not offered */ }
    try { media.setActionHandler('pause', () => { if (!session?.rests) setMute(true) }) } catch { /* not offered */ }
  }
  const request = () => navigator.wakeLock?.request('screen').catch(() => null) ?? Promise.resolve(null)
  const w = { lock: request(), visible: () => {
    if (document.visibilityState !== 'visible' || wake !== w) return
    // Kept in its window behind another hub, the page still held the last one.
    const held = w.lock
    w.lock = request()
    void held.then((l) => l?.release()).catch(() => {})
  } }
  wake = w
  document.addEventListener('visibilitychange', w.visible)
}

/** The microphone he chose, for calls and voice messages; the system's when that one is not there. */
export const chosenInput = (): MediaTrackConstraints => ui.input ? { deviceId: ui.input } : {}
/** The page has the microphone open for a call. */
export const holdsMicrophone = () => Boolean(session?.stream)
// `id`: that microphone or none. Without it the chosen one.
const openInput = (id?: string) => navigator.mediaDevices.getUserMedia({ audio: {
  ...(id ? { deviceId: { exact: id } } : chosenInput()), noiseSuppression: ui.noise === 'standard', echoCancellation: true, autoGainControl: true, channelCount: 1,
} })

/** Why no microphone opened, in words he can act on. */
export function noMicrophone(e: unknown) {
  if (!navigator.mediaDevices) return 'it needs the app, or an https address.'
  const { name, message } = e instanceof Error || e instanceof DOMException ? e : { name: '', message: '' }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    // A browser asks for each page; the system can refuse the browser itself, and then says so.
    return native || /system/i.test(message) ? `access is off. Allow it for ${native ? 'Vocorum' : 'this browser'} in this device’s settings.` : 'access is off. Allow it beside the address of this page.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'none was found on this device.'
  if (name === 'NotReadableError' || name === 'AbortError') return 'it did not start. Another app may be using it.'
  return 'it did not start.'
}
// A talk has its Retry beside the words (Talk.tsx).
const listening = (why: string) => `${why} You can still listen.${ui.talk ? '' : ' Retry in Voice Settings.'}`
const denied = (e: unknown) => listening(`Microphone unavailable: ${noMicrophone(e)}`)

// Bind the choices to the call that opened the menu. Even a new call in
// the same room cannot receive a late permission result or menu action.
export async function inputRetries() {
  const s = session
  if (!s || !ui.listenOnly) return []
  const devices = await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])
  if (session !== s || !ui.listenOnly) return []
  const inputs = (devices ?? []).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
  return [
    { label: 'Retry Microphone', retry: () => retryInput(s) },
    ...inputs.map((d, i) => ({ label: `Retry with ${d.label || `Microphone ${i + 1}`}`, retry: () => retryInput(s, d.deviceId) })),
  ]
}

/** Once more the microphone he chose, after it did not open. */
export const retryMicrophone = async () => { if (session) await retryInput(session) }

async function retryInput(s: Session, id?: string) {
  if (session !== s || !ui.listenOnly || s.retrying || s.stream) return
  s.retrying = true
  try {
    const stream = await openInput(id)
    if (session !== s) {
      stream.getTracks().forEach(track => track.stop())
      return
    }
    s.stream = stream
    await startCapture(s, stream)
    if (session !== s || s.stream !== stream) return
    // Selecting an input restores capture, not consent to transmit. Keep
    // the mute already seen by the other participants until explicit Unmute.
    // In a talk nobody else listens, and speaking is what it is for.
    set({ listenOnly: false, mute: ui.talk ? ui.mute : true, error: null })
    sendState()
  } catch (e) {
    if (session !== s) return
    if (s.stream) captureFailed(s)
    else set({ error: denied(e) })
  } finally { s.retrying = false }
}

/** The microphone for this call and the next. In a call it is changed over at once: the old one is let go
 *  first (a phone gives one at a time), and mute stays as it is. */
export async function setInput(id: string) {
  const input = id === 'default' ? '' : id
  if (input === ui.input) return
  localStorage.setItem('voice:input', input)
  set({ input })
  const s = session
  // Changing over already: that run ends on the last choice. Without a microphone, Retry opens it.
  if (!s?.stream || s.retrying) return
  s.retrying = true
  try {
    let opened: string
    do {
      opened = ui.input
      stopCapture(s)
      set({ speaking: { ...ui.speaking, [s.meId]: false } })
      const stream = await openInput()
      if (session !== s) return stream.getTracks().forEach(track => track.stop())
      s.stream = stream
      if (opened === ui.input) await startCapture(s, stream)
    } while (session === s && opened !== ui.input)
  } catch (e) {
    if (session !== s) return
    stopCapture(s)
    set({ listenOnly: true, error: denied(e) })
    sendState()
  } finally { s.retrying = false }
}

/** Join a voice channel, or with `live` (and its name) talk to a thread, its talk room, or call a person. */
export async function join(channelId: string, meId: string, live?: { title: string; person?: boolean; /** Why this person can't be reached, where that is known. */ why?: () => string | null }, leaveOther = false) {
  const person = live?.person === true, talk = Boolean(live) && !person
  if (ui.channelId === channelId && ui.status !== 'idle') return
  if (!leaveOther && asksToLeaveCall(() => void join(channelId, meId, live, true))) return
  leave()
  // Talking is the point of a talk: it opens with the mic live, and so does a call to a person.
  set({ channelId, status: 'connecting', error: null, talk, person, talkEnded: null, open: null, hears: talk ? 'opens' : 'yes', ...(live && { mute: false }) })
  if (live) background(live.title)
  const attempt: { output?: Output } = {}
  pending = attempt
  // Must start inside the click: an iPhone's browser only plays audio started by a tap. The app plays without one, and
  // iOS starts the sound on the page's own thread: there the frame that shows the press goes first.
  if (native) {
    await afterFrame()
    if (pending !== attempt) return
  }
  const ctx = new AudioContext({ sampleRate: 48000 })
  const audio = new AbortController()
  wakeAudio(ctx, audio.signal)
  const mix = ctx.createGain()
  mix.gain.value = ui.deaf ? 0 : 1
  const out = ctx.createMediaStreamDestination()
  mix.connect(out)
  const player = new Audio()
  player.srcObject = out.stream
  void player.play().catch(() => {})
  if (ui.output) void soundsFrom(player, ui.output)
  keepsSounding(player, audio.signal)

  const output: Output = { ctx, player, audio }
  attempt.output = output
  let stream: MediaStream | null = null
  try {
    stream = await openInput()
  } catch (e) {
    if (pending === attempt) set({ listenOnly: true, error: denied(e) })
  }
  if (pending !== attempt) {
    stream?.getTracks().forEach((t) => t.stop())
    return
  }
  pending = null

  // In the Vocorum app the app holds the socket (its page cannot reach the hub itself).
  const query = `channel=${encodeURIComponent(channelId)}${talk ? '&talk=1' : ''}${hasDecoder ? '' : '&format=pcm'}`
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  let name = lineName(), opened = false
  /** `back`: the line that broke, to a hub that knows of lines, and how much of the voice came on it. */
  const reach = (back?: { line: string; heard: number }) => {
    const its = `${query}&line=${name}${back ? `&back=${back.line}&heard=${back.heard}` : ''}`
    const ws = native ? nativeVoiceSocket(its, { leaveOther, keepsAll: talk }) : new WebSocket(`${proto}//${location.host}/client/voice?${its}`)
    ws.binaryType = 'arraybuffer'
    return ws
  }
  let ws: WebSocket
  try {
    ws = reach()
  } catch {
    stream?.getTracks().forEach((t) => t.stop())
    stopOutput(output)
    background(null)
    const why = person ? 'The call could not start. Try again.' : 'Could not reach the hub for voice. Join again to retry.'
    set({ channelId: null, status: 'idle', talk: false, person: false, ...(live ? { talkEnded: why, mute: savedMute() } : { error: why }) })
    return
  }
  const s: Session = { ws, ctx, mix, player, audio, stream, source: null, capture: null, encoder: null, peers: new Map(), timestamp: 0, quietFrames: 0, meId, unsent: talk ? new Kept() : null, came: 0, played: 0, heard: null, line: new AbortController() }
  session = s

  const ended = (e: Closed, opened: boolean) => {
    if (live) set({ talkEnded: (!opened && live.why?.()) || (person ? callClosed : talkClosed)(e, opened) })
    else set({ error: CLOSED[e.code] ?? (e.code === 1000 ? null : e.reason || 'Voice disconnected. Join again to reconnect.') })
  }
  let unheard: ReturnType<typeof setTimeout> | undefined
  // The line broke, and the call did not: the microphone and the sound stay, and it is opened again until it is there.
  // A call to a person would ring him.
  let last: { line: string; heard: number } | null = null, spoken = new Set<string>(), broke = 0, tries = 0, openAt = 0
  const giveUp = (e: Closed) => {
    if (session !== s) return
    const { open, channelId } = ui
    leave()
    // The rest of his sentence never came: what there is of it is his to send.
    if (open && !open.held && channelId) keepWords(channelId, open.text)
    ended(e, true)
  }
  const goesBack = (e: Closed) => {
    s.line.abort()
    s.line = new AbortController()
    clearTimeout(s.again)
    if (!last) {
      last = { line: name, heard: s.heard ?? s.came }
      broke = performance.now()
      // One that breaks as soon as it is there is not opened again at once each time.
      if (broke - openAt > 5000) tries = 0
      s.unsent?.broke()
      s.quiet ??= setTimeout(() => {
        s.quiet = undefined
        set({ status: 'connecting', speaking: ui.speaking[meId] ? { [meId]: true } : {} })
      }, QUIET_MS)
    }
    const announced = hubBackBy - performance.now(), wait = announced > 0 ? announced : NEXT_TRY_MS[Math.min(tries++, NEXT_TRY_MS.length - 1)]!
    const next = () => {
      awaited = null
      window.clearTimeout(timer)
      if (session !== s) return
      if (performance.now() - broke > TRIES_MS) return giveUp(e)
      name = lineName()
      try { listen(s.ws = reach(last!)) } catch { giveUp(e) }
    }
    const timer = window.setTimeout(next, wait)
    s.line.signal.addEventListener('abort', () => window.clearTimeout(timer))
    awaited = next
  }
  const isBack = (ws: WebSocket, got: number | null, speaking: string[] = []) => {
    last = null
    clearTimeout(s.quiet)
    s.quiet = undefined
    spoken = new Set([meId, ...speaking])
    if (ui.status !== 'connected') set({ status: 'connected', speaking: Object.fromEntries([...spoken].filter((id) => id !== meId || ui.speaking[id]).map((id) => [id, true])) })
    else setTimeout(() => {
      if (session === s && s.ws === ws) set({ speaking: Object.fromEntries(Object.entries(ui.speaking).filter(([id]) => spoken.has(id))) })
    }, SAID_AGAIN_MS)
    s.unsent?.flow(got, (frame) => ws.readyState === WebSocket.OPEN && ws.send(frame), sendState)
  }
  const listen = (ws: WebSocket) => {
    clearTimeout(unheard)
    const { signal } = s.line
    // A line that swallows everything opens nothing and says nothing: a browser waits minutes for it.
    const late = setTimeout(() => { if (session !== s || s.ws !== ws) return; if (opened) return dead(); leave(); ended({ code: 1006, reason: '' }, false) }, opened ? TRY_MS[Math.min(tries, TRY_MS.length) - 1] ?? TRY_MS[0] : OPEN_MS)
    const dead = () => {
      if (session !== s || s.ws !== ws) return
      clearTimeout(late)
      ws.onclose = null
      // For the case that it still gets there: this is not his end of it.
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'lost' }))
      ws.close()
      goesBack({ code: 1006, reason: '' })
    }
    const line = watch(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'here' })) }, () => { if (!person) dead() }, () => Object.values(ui.speaking).some(Boolean))
    signal.addEventListener('abort', () => (clearTimeout(late), line.end()))
    ws.onopen = () => {
      clearTimeout(late)
      if (session !== s || s.ws !== ws) return
      line.came()
      doubted = line.doubt
      // Whether he holds is this page's own word, and an answer on it can be older than his hand. A new line knows of no hold.
      if (ui.speed?.hold) set({ speed: { ...ui.speed, hold: false } })
      untold = pressed !== null
      if (!opened) set({ since: Date.now(), elapsedSince: performance.now() })
      // One of a hub that says nothing of lines is a new call to it.
      else setTimeout(() => { if (session === s && s.ws === ws && last) isBack(ws, null) }, s.unsent ? OLD_HUB_MS : 0)
      s.came = s.played = 0
      s.heard = null
      opened = true
      openAt = performance.now()
      // One that is back says so once the hub has said what it had of the last one.
      if (!last) set({ status: 'connected' })
      sendState()
      tellHeld(s)
      // An older hub does not say it.
      if (ui.hears === 'opens') unheard ??= setTimeout(() => { if (session === s && s.ws === ws) set({ hears: 'yes' }) }, HEARS_WITHIN_MS)
    }
    ws.onclose = (e) => {
      clearTimeout(late)
      if (session !== s || s.ws !== ws) return
      // The app says so of any answer but a line, also where the hub is on its way back.
      if (opened && !person && (broken(e.code) || (last && /\(5\d\d\)/.test(e.reason)))) return goesBack(e)
      leave()
      ended(e, opened)
    }
    ws.onmessage = (e) => {
      if (session !== s || s.ws !== ws) return
      line.came()
      if (typeof e.data === 'string') {
        const msg = JSON.parse(e.data) as { op?: string; got?: number | null; back?: boolean; __voice?: string; user_id?: string; speaking?: boolean | string[]; message?: string; dropped?: number; kept?: number; rate?: number | null; hold_rate?: number; hold?: boolean; voice?: string; text?: string | null; hears?: VoiceUi['hears'] }
        if (msg.op === 'here') {
          line.came(true)
          s.knows = true
          if (msg.back) isBack(ws, msg.got ?? null, Array.isArray(msg.speaking) ? msg.speaking : [])
          else if (typeof msg.got === 'number' && !s.unsent?.late) s.unsent?.has(msg.got)
          return
        }
        // The last agent has left the room: people alone have no speed.
        if (msg.op === 'speed' && msg.rate === null) {
          pressed = null
          untold = false
          set({ speed: null })
        }
        if (msg.op === 'speed' && typeof msg.rate === 'number' && typeof msg.hold_rate === 'number') {
          if (msg.rate === pressed) pressed = null
          else if (untold) ws.send(JSON.stringify({ op: 'speed', rate: pressed }))
          untold = false
          if (pressed === null) set({ speed: { rate: msg.rate, holdRate: msg.hold_rate, hold: ui.speed?.hold ?? false } })
        }
        // The last agent has left the room: people alone have no sentence to hold. What he held goes into his message
        // box, and as others may hear him he stays muted.
        if (msg.op === 'open' && msg.text === null) set({ open: null, opens: false })
        else if (msg.op === 'open') {
          // His turn ended as he pressed Hold: it is sent, nothing is held, and his microphone and sound are as before,
          // off if he had them off: he pressed nothing.
          if (!msg.text) setHold(false, undefined, { mute: mutedBefore || ui.deaf, deaf: ui.deaf })
          set({ open: msg.text ? { text: msg.text, held: ui.open?.held ?? false } : null, opens: true })
          if (ui.open?.held) keepHeld()
          else keepSentence(s)
        }
        if (msg.op === 'hears' && msg.hears) {
          const hears = msg.hears
          clearTimeout(unheard)
          const early = hears === 'yes' ? 0 : HEARS_WITHIN_MS - (performance.now() - ui.elapsedSince)
          if (early <= 0) set({ hears })
          else set({ hears: 'opens' }), unheard = setTimeout(() => { if (session === s && s.ws === ws) set({ hears }) }, early)
        }
        if (msg.op === 'speaking' && msg.user_id) spoken.add(msg.user_id), set({ speaking: { ...ui.speaking, [msg.user_id]: Boolean(msg.speaking) } })
        if (msg.op === 'voice' && msg.user_id) {
          const { playout, out } = peerFor(s, msg.user_id)
          if (msg.voice === 'cut') {
            clearTimeout(s.again)
            s.again = undefined
            s.heard = null
            cut(s, playout, out.gain)
          }
          else turnDown(s.ctx, out.gain, msg.voice === 'low')
        }
        if (msg.op === 'error') set({ error: msg.message ?? 'Voice error' })
        // From the iPhone and iPad app: it let go of a speaker's audio that came too late (once per
        // speaker per burst). Counted with that speaker's playout; there is no audio in it.
        if (msg.__voice === 'late' && msg.user_id) {
          const { playout } = peerFor(s, msg.user_id), dropped = Number(msg.dropped) || 0
          droppedInApp(playout, dropped)
          s.came += dropped
          s.played += dropped
          tooLate(s, playout, s.came - dropped - (Number(msg.kept) || 0))
        }
        return
      }
      receive(s, new Uint8Array(e.data as ArrayBuffer))
    }
  }
  listen(ws)

  if (stream) {
    try { await startCapture(s, stream) } catch { if (s.stream === stream) captureFailed(s) }
  }
}

// The call's audio stops when the system takes it (iOS: a phone call, Siri, another app's sound, the
// app put away): the context is suspended or interrupted, and nothing is heard or sent while the call
// still says Listening. It is resumed as soon as the page may: at once, when the page is shown again,
// and at his next touch (iOS lets audio start again only from one).
function wakeAudio(ctx: AudioContext, signal: AbortSignal) {
  const resume = () => {
    // Only a context the system has stopped ('interrupted' is Safari's own state for it).
    const state: string = ctx.state
    if (signal.aborted || (state !== 'suspended' && state !== 'interrupted')) return
    if (inWindow()) void ctx.resume().catch(() => {})
  }
  // The context is the call's own: its handler property, not a listener added to it.
  ctx.onstatechange = resume
  document.addEventListener('visibilitychange', resume, { signal })
  document.addEventListener('pointerdown', resume, { signal, capture: true })
}

// A phone call, an alarm or Siri has the microphone, or has given it back: the call rests and goes on by itself. Others see
// him muted. Muted, what he has said so far would go to the agent, so his open sentence is held, as with Hold; only once, as
// he may press Resume.
function rest(s: Session, on: boolean) {
  if (session !== s || Boolean(s.rests) === on) return
  s.rests = on
  tell()
  if (on) {
    mic = 0
    set({ speaking: { ...ui.speaking, [s.meId]: false } })
    keepSentence(s)
  } else {
    if (s.kept && ui.open?.held) setHold(false, undefined, { mute: mutedBefore, deaf: ui.deaf })
    s.kept = false
    void s.ctx.resume().catch(() => {})
    if (s.player.paused) void s.player.play().catch(() => {})
  }
  // In a talk the hub reads muted as an end: there only the hold tells it.
  if (!ui.talk) sendState()
}
function keepSentence(s: Session) {
  if (!s.rests || s.kept || !ui.open || ui.open.held) return
  s.kept = true
  setHold(true)
}

async function startCapture(s: Session, stream: MediaStream) {
  // Permission withdrawal and a disconnected device can end the track
  // without a worklet error. Retire only this input, keeping playout alive.
  const input = stream.getAudioTracks()[0]
  if (!input || input.readyState === 'ended') return captureFailed(s)
  const watch = s.inputWatch = new AbortController()
  const lost = () => { if (s.stream === stream) captureFailed(s) }
  input.addEventListener('ended', () => {
    if (s.stream !== stream) return
    lost()
    // A headset that was taken off or ran empty: a talk goes on with the microphone that is there. Others hear a call, so there he decides.
    if (ui.talk) void retryInput(s)
  }, { signal: watch.signal })
  for (const type of ['mute', 'unmute'] as const) input.addEventListener(type, () => { if (s.stream === stream) rest(s, input.muted) }, { signal: watch.signal })
  rest(s, input.muted)
  await s.ctx.audioWorklet.addModule('/voice-worklet.js')
  if (session !== s || s.stream !== stream) return
  if (input.readyState !== 'live') return lost()
  s.source = s.ctx.createMediaStreamSource(stream)
  const capture = new AudioWorkletNode(s.ctx, 'voice-capture')
  s.capture = capture
  capture.onprocessorerror = lost
  s.source.connect(capture)
  if (hasEncoder) {
    s.encoder = new AudioEncoder({
      output: (chunk) => {
        if (session !== s || s.capture !== capture || input.readyState !== 'live' || silent()) return
        const frame = new Uint8Array(chunk.byteLength + 1)
        chunk.copyTo(frame.subarray(1))
        sendSound(s, frame)
      },
      error: () => {
        if (s.capture === capture) s.encoder = null
      },
    })
    s.encoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 32000, opus: { frameDuration: 20000 } } as AudioEncoderConfig)
  }
  capture.port.onmessage = (e: MessageEvent<{ pcm: Float32Array<ArrayBuffer>; level: number }>) => {
    if (session !== s || s.capture !== capture || input.readyState !== 'live') return
    mic = e.data.level
    const talking = !ui.mute && !ui.listenOnly && e.data.level > SPEAKING_LEVEL
    s.quietFrames = talking ? 0 : s.quietFrames + 1
    // The ring stays on through short pauses between words (300 ms).
    const speaking = talking || (Boolean(ui.speaking[s.meId]) && s.quietFrames < 15)
    const began = speaking && !ui.speaking[s.meId]
    if (speaking !== Boolean(ui.speaking[s.meId])) set({ speaking: { ...ui.speaking, [s.meId]: speaking } })
    lastSoundIsOut()
    // His last sound has left the encoder by then: the hub hears that he paused, and not the line.
    if (s.unsent && s.quietFrames === PAUSED_FRAMES && !silent()) sendSound(s, SILENCE)
    if (silent() || !speaking || (s.ws.readyState !== WebSocket.OPEN && !s.unsent?.waits)) return
    // It tells of his pauses: the hearing then takes a gap for the line, from his first word on.
    if (began && s.unsent) sendSound(s, SILENCE)
    const pcm = e.data.pcm
    if (s.encoder) {
      s.encoder.encode(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: 960, numberOfChannels: 1, timestamp: s.timestamp, data: pcm }))
      s.timestamp += 20000
    } else {
      const frame = new Uint8Array(1 + 960 * 2)
      frame[0] = 1
      const view = new DataView(frame.buffer)
      for (let i = 0; i < 960; i++) view.setInt16(1 + i * 2, Math.max(-1, Math.min(1, pcm[i]!)) * 0x7fff, true)
      sendSound(s, frame)
    }
  }
}

// In a talk also while the line is away: then it is kept, and sent after.
function sendSound(s: Session, frame: Uint8Array<ArrayBuffer>) {
  const { full } = s.unsent ?? {}
  if ((s.unsent?.add(frame) ?? true) && s.ws.readyState === WebSocket.OPEN) s.ws.send(frame)
  if (s.unsent && s.unsent.full !== full) tell()
}

/** The line is away, and what he says is kept for it: his microphone runs, and there is room. */
const keeps = () => Boolean(session?.unsent?.waits && !session.unsent.full && session.capture && !session.rests && !ui.mute && !ui.listenOnly)
export const useKeeps = () => useSyncExternalStore(subscribe, keeps)

// One packet of someone else's audio: [id length][user id][Opus, or PCM s16 when asked for].
function receive(s: Session, data: Uint8Array) {
  const idLength = data[0]!
  const userId = new TextDecoder().decode(data.subarray(1, 1 + idLength))
  const payload = data.subarray(1 + idLength)
  const peer = peerFor(s, userId)
  s.came++
  if (peer.decoder) {
    peer.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: 0, data: payload }))
    return
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const samples = new Float32Array(payload.byteLength / 2)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000
  schedule(s, peer, samples)
}

function peerFor(s: Session, userId: string): Peer {
  let peer = s.peers.get(userId)
  if (!peer) {
    peer = { decoder: null, playout: newPlayout(), out: s.ctx.createGain(), analyser: null }
    peer.out.connect(s.mix)
    if (hasDecoder) {
      const p = peer
      p.decoder = new AudioDecoder({ output: (audio) => play(s, p, audio), error: () => (p.decoder = null) })
      p.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 })
    }
    s.peers.set(userId, peer)
  }
  return peer
}

function play(s: Session, peer: Peer, audio: AudioData) {
  const samples = new Float32Array(audio.numberOfFrames)
  audio.copyTo(samples, { planeIndex: 0, format: 'f32-planar' })
  audio.close()
  schedule(s, peer, samples)
}

function schedule(s: Session, peer: Peer, samples: Float32Array<ArrayBuffer>) {
  const { dropped } = peer.playout.stats
  const gap = playFrame(s.ctx, peer.playout, peer.out, samples)
  s.played++
  if (peer.playout.stats.dropped > dropped) tooLate(s, peer.playout, s.played - (peer.playout.stats.dropped - dropped))
  if (gap) for (const fn of gapListeners) fn({ at: performance.now(), ...gap })
}

// In a talk nothing of the answer is lost with it: the hub is told how far he heard it, and it is said again from there.
// Until that comes there is nothing to hear.
const AGAIN_WITHIN_S = 1.5
function tooLate(s: Session, playout: Playout, heard: number) {
  if (!s.unsent || !s.knows) return
  s.heard = Math.min(s.heard ?? heard, Math.max(0, heard))
  playout.deafUntil = s.ctx.currentTime + AGAIN_WITHIN_S
  s.again ??= setTimeout(() => {
    s.again = undefined
    if (session === s && s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ op: 'again', heard: s.heard }))
    s.heard = null
  }, 200)
}

/** A voice in a call stood still in the middle (playout.ts Gap): when it was seen to have, on the page's clock. Kept in
 *  the owner's record (telemetry.ts). */
export type VoiceGap = { at: number } & Gap
const gapListeners = new Set<(gap: VoiceGap) => void>()
export function onVoiceGap(fn: (gap: VoiceGap) => void) {
  gapListeners.add(fn)
  return () => void gapListeners.delete(fn)
}

/** He spoke over a voice and it fell silent: when (on the page's clock), how much of it was let go that waited here (ms),
 *  and what the device's own output adds until it is silent (c, ms). Kept in the owner's record (telemetry.ts). */
export type VoiceCut = { at: number; ms: number; c: number }
const cutListeners = new Set<(cut: VoiceCut) => void>()
export function onVoiceCut(fn: (cut: VoiceCut) => void) {
  cutListeners.add(fn)
  return () => void cutListeners.delete(fn)
}

function cut(s: Session, playout: Playout, gain: AudioParam) {
  const waiting = cutPlayout(s.ctx, playout, gain)
  if (!waiting) return
  const ms = Math.round(waiting * 1000)
  const told = { at: performance.now() + FADE * 1000, ms, c: Math.round((s.ctx.outputLatency || s.ctx.baseLatency || 0) * 1000) }
  for (const fn of cutListeners) fn(told)
}

/** Dismiss why the last talk or call ended (Talk.tsx). */
export const endedTalk = (why: null) => set({ talkEnded: why })
// Which microphone, which speaker and how much noise: of this device, in each of its windows.
fromOtherWindow(['voice:noise'], () => void setNoise(saved('noise', 'standard') as NoiseMode))
fromOtherWindow(['voice:output'], () => void setOutput(saved('output', '')))
fromOtherWindow(['voice:input'], () => void setInput(saved('input', '') || 'default'))
