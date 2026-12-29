// Voice notes on the iPhone and iPad: the app opens the microphone (its feature `mic`). Asked by the page, iOS
// opens it on the page's own thread, and the first half second under the finger went with it. The app sends the
// sound in pieces, with its loudness, and keeps a copy of its own until the note is stored here (voiceDraft.ts):
// what the page missed, or was ended before it had, is read from that copy.
//
// Everywhere else, and when the app's way is not to be had, recorder.ts records by itself as it always did.
import type { Packed } from './idb-blobs.ts'
import { appCan, appReady, invoke, invokeNews } from './native.ts'
import { timed } from './perf.ts'
import type { Spoken } from './upload-parts.ts'
import { fewer, LEVEL_SECS, levelByte } from './waveform.ts'

/** Of a recording whose loudness was heard as it was made: its length and waveform (voice-outbox.ts `analyse`). */
export const heardAs = new WeakMap<Blob, Spoken>()

/** A press on the microphone (`at`, performance.now), and when it recorded: `ms` later. `s`: whether the page had it open still. `took`: where the
 *  app's part of that went, by step (Mic.swift: ms; `haptics` 1 or 0, whether iOS plays taps meanwhile), none where its
 *  engine still ran. Kept in the owner's record (telemetry.ts): the page's own times go with each start of the app. */
export type MicLive = { s: 'cold' | 'warm'; at: number; ms: number; took?: Record<string, number> }
const listeners = new Set<(live: MicLive) => void>()
export function onMicLive(fn: (live: MicLive) => void) {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
export const micLive = (live: MicLive) => { for (const fn of listeners) fn(live) }

/** Why the app's take ended by itself, or never began. `silent`: the app gave no answer. */
export type Ended = 'call' | 'background' | 'route' | 'none' | 'denied' | 'busy' | 'failed' | 'silent'
/** It did: which way, and how long it had recorded (`ms`). Kept in the owner's record, as MicLive is: a call that took the
 *  microphone looks there as a fault of ours otherwise. */
export type MicEnd = { s: Ended; ms: number }
const endings = new Set<(end: MicEnd) => void>()
export function onMicEnd(fn: (end: MicEnd) => void) {
  endings.add(fn)
  return () => void endings.delete(fn)
}
/** A recording rested while something else had the microphone (recorder.ts `rest`): for how long (`ms`), and how that ended:
 *  it went on, or he sent it, dropped it or it broke off as it rested. Kept in the owner's record, as MicLive is. */
export type MicRest = { s: 'on' | 'send' | 'dropped' | 'lost'; ms: number }
const rests = new Set<(rest: MicRest) => void>()
export function onMicRest(fn: (rest: MicRest) => void) {
  rests.add(fn)
  return () => void rests.delete(fn)
}
// The record keeps no time over an hour (src/telemetry.ts): a longer call counts as one.
export const micRest = ({ s, ms }: MicRest) => { for (const fn of rests) fn({ s, ms: Math.min(Math.round(ms), 3.6e6) }) }
// `rests`: a phone call, an alarm or Siri took the microphone, and the take waits for it; the next `live`: it goes on.
type News = { t: 'asking' } | { t: 'live'; took?: Record<string, number> } | { t: 'rests' } | { t: 'level'; v: number } | { t: 'data'; at: number; bytes: string } | { t: 'ended'; why: Ended }
export type AppTake = {
  /** How loud the last 100 ms were (RMS, 0 to 1). */
  level: () => number
  /** Ends it, and answers once what the app has of it is here: whether all of it is. Nothing comes after that. */
  stop: () => Promise<boolean>
  /** Its length and waveform, once it has ended: the loudness the app told is that of the sound in the file. Nothing where a
   *  tenth of a second of it did not come. */
  heard: () => Spoken | undefined
  /** Ends it, and the app's copy goes. */
  cancel: () => void
}

// It answers in well under a second. One that has not by then is let be until the page is loaded again.
const ANSWER_MS = 3_000
let unanswered = false
export const appRecords = () => appCan('mic') && !unanswered

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
/** What the app has of a take from byte `from` on. */
const read = (nonce: string, from: number) => invoke<{ bytes: string }>('mic_read', { nonce, from }).then((r) => bytesOf(r.bytes))

// Takes this page has whole. Of every other the app keeps its copy, for the next start if need be.
const whole = new Set<string>()
// Those the app has more of than this page: they come back at a next start.
const more = new Set<string>()
/** Whether the app will bring this take back, whole. */
export const appHasMore = (nonce: string) => more.has(nonce)

/** Records under `nonce`. `box`: the message box it is for, kept with it by the app. A piece is handed on as its bytes:
 *  a Blob made while storage's process is away (device-db.ts) is empty from the start, and nothing says so. */
export function appTake(nonce: string, box: string, on: { live: (took?: Record<string, number>) => void; rests: (on: boolean) => void; piece: (sound: Packed) => void; ended: (why: Ended) => void }): AppTake {
  // When it began to record, moved on by as long as it rested since.
  let began: number | undefined, rested: number | undefined
  const gone = (why: Ended) => {
    const ms = began === undefined ? 0 : Math.round((rested ?? performance.now()) - began)
    on.ended(why)
    for (const fn of endings) fn({ s: why, ms })
  }
  let seconds = 0, have = 0, over = false, closed = false, filling: Promise<boolean> | undefined
  const levels: number[] = []
  const put = (at: number, bytes: Uint8Array) => {
    const known = have - at
    // A piece before this one did not come.
    if (known < 0) return void fill()
    if (closed || known >= bytes.length) return
    have += bytes.length - known
    on.piece({ bytes: bytes.slice(known).buffer, type: 'audio/mp4' })
  }
  const fill = () => (filling ??= (async () => {
    const from = have
    try {
      put(from, await read(nonce, from))
      return true
    } catch { return false } finally { filling = undefined }
  })())
  const end = (why: Ended) => {
    if (over) return
    over = true
    window.clearTimeout(silence)
    gone(why)
  }
  const silence = window.setTimeout(() => {
    unanswered = true
    cancel()
    gone('silent')
  }, ANSWER_MS)
  // `rests`: this page knows that word. A page that does not takes the second `live` for a new take, so the app ends the take there.
  const started = invokeNews<News>('mic_start', { nonce, box, rests: true }, (n) => {
    if (n.t === 'data') return put(n.at, bytesOf(n.bytes))
    if (n.t === 'ended') return end(n.why)
    if (n.t === 'level') levels.push(n.v)
    if (over) return
    window.clearTimeout(silence)
    if (n.t === 'rests' && began !== undefined && rested === undefined) {
      rested = performance.now()
      return on.rests(true)
    }
    if (n.t !== 'live') return
    if (began !== undefined) {
      if (rested === undefined) return
      began += performance.now() - rested
      rested = undefined
      return on.rests(false)
    }
    began = performance.now()
    on.live(n.took)
    // Where the app's part of the wait went (ms by step), for the device's log beside recorder.ts's mic-live-*.
    for (const [step, ms] of Object.entries(n.took ?? {})) if (/^[a-z]{1,16}$/.test(step) && Number.isFinite(ms)) timed(`mic-app-${step}`, ms, 0)
  }).catch(() => end('failed'))
  // A call made straight after another may overtake it in the app.
  const then = async <T>(cmd: string) => { await started; return invoke<T>(cmd, { nonce }) }
  const cancel = () => {
    over = true
    window.clearTimeout(silence)
    void then('mic_cancel').catch(() => {})
  }
  return {
    level: () => levels.at(-1) ?? 0,
    async stop() {
      const last = async () => {
        const all = over ? undefined : await then<{ bytes: number; seconds?: number }>('mic_stop').then((r) => (seconds = r.seconds ?? 0, r.bytes), () => undefined)
        over = true
        await filling
        // The app's own copy can be short too (a full disk): what it says it sent counts.
        return (all !== undefined && have >= all) || (await fill() && (all === undefined || have >= all))
      }
      const ok = await Promise.race([last(), new Promise<boolean>((done) => window.setTimeout(done, ANSWER_MS, false))])
      closed = true
      ;(ok ? whole : more).add(nonce)
      return ok
    },
    heard: () => levels.length && Math.floor(seconds / LEVEL_SECS + 1e-6) === levels.length
      ? { durationSecs: Math.round(seconds * 100) / 100, waveform: btoa(String.fromCharCode(...fewer(levels.map(levelByte)))) } : undefined,
    cancel,
  }
}

/** This device keeps the note itself now, or he let it go (`gone`): the app's copy goes. */
export function appLetGo(nonce: string, gone: boolean) {
  if (!appCan('mic') || !(whole.delete(nonce) || gone)) return
  more.delete(nonce)
  void invoke('mic_have', { nonce }).catch(() => {})
}
/** Signed out: everything it recorded goes. */
export const appForget = async () => { if (appCan('mic')) await invoke('mic_forget').catch(() => {}) }

/** Takes the page never had whole, from before it was loaded, and the rest of one of them. */
export type LeftTake = { nonce: string; box: string; bytes: number; rest: (from: number) => Promise<Blob> }
export async function appLeft(): Promise<LeftTake[]> {
  await appReady
  if (!appCan('mic')) return []
  const { takes } = await invoke<{ takes: { nonce: string; box: string; bytes: number }[] }>('mic_left')
  for (const { nonce } of takes) more.add(nonce)
  return takes.map(({ nonce, box, bytes }) => ({ nonce, box, bytes, rest: async (from) => new Blob([await read(nonce, from)], { type: 'audio/mp4' }) }))
}
