// Interaction telemetry: how the hub's owner uses the app, recorded on his own devices and sent to
// his hub only (src/telemetry.ts keeps it and checks every event again). On unless he turned it off
// for the hub; a device signed in as anyone else never records.
//
// What is recorded: the kind of view he is on (a channel, a thread, the Inbox ... never which), and
// taps, long presses, swipes, scrolls, focus, key presses as counts, layers opening (menus, sheets,
// dialogs), the app going to the back and coming to the front, the keyboard, the network and the
// window's size, what could not be drawn (its error's name and where in the app's code), and that a red note came up (a number for its words). A control is named by what the source calls it: tags, class names and roles of
// itself and of what it sits in (`div.composer > button.icon-button.mic`). Never text, labels,
// titles or ids: a label can hold a thread's or a person's name. Where: as a share of the window.
//
// Listeners are passive and at the window; nothing is measured while a finger moves or a list
// scrolls (positions come from the events themselves), so recording costs the app no frame.

import { appReady } from './native.ts'
import { displayTouches } from './show-touches.ts'
import { onTap } from './haptics.ts'
import { onLineFault } from './run-line.ts'
import { onMicEnd, onMicLive, onMicRest } from './app-mic.ts'
import { onVoiceCut, onVoiceGap } from './voice.ts'
import { onHistory, type HistoryRecord } from './history-record.ts'
import { onFilmPlayed } from './film-watch.ts'
import { onDeadTap, type DeadTap } from './dead-taps.ts'
import { onLoadRecord, type LoadRecord } from './load-record.ts'
import { noteNumber, onRedNote } from './red-notes.ts'
import { forgetStart, onOpened, type OpenRecord } from './chat-open.ts'
import { onRead, type ReadRecord } from './read-moved.ts'
import { watchStrokes, type Cause, type Stroke } from './strokes.ts'
import { onFirstPicture, type FirstPicture } from './first-picture.ts'
import { feltSince, onFeel, type FeltRecord, type GestureKind, type LandingRecord, type NativeKind, type ReleaseKind } from './perf.ts'

// Each gesture perf.ts times (GESTURE_KINDS) is an event of its own kind: `ms` from the touch to the
// first changed frame, `c` the frames lost while it moved, `t` and `m` when the touch was. A move the
// app timed itself (NATIVE_KINDS) keeps its own numbers: `ms`, `frames`, `late`, `longestMs`, `hz`.
// A sheet let go of (RELEASE_KINDS) keeps what the page decided on: `s` what the sheet did, `dy` how
// far it had come, `sp` the last move's speed (px/ms), `gap` the ms from that move to the end of the
// touch, `moves` the moves it saw. A stroke over a list (strokes.ts) keeps what the list did under it and what
// happened to the list on the way (`by`), a write of its place with where in the app's code it was.
export type Kind = 'view' | 'tap' | 'hold' | 'swipe' | 'scroll' | 'focus' | 'keys' | 'layer' | 'app' | 'keyboard' | 'network' | 'resize' | 'run-line' | 'haptic' | 'mic-live' | 'mic-end' | 'mic-rest' | 'voice-cut' | 'voice-gap' | 'film' | 'notice' | GestureKind | NativeKind | ReleaseKind | LandingRecord['kind'] | Stroke['k'] | HistoryRecord['k'] | LoadRecord['k'] | DeadTap['k'] | OpenRecord['k'] | FirstPicture['k'] | ReadRecord['k'] | 'native-glide' | 'fault'
export type Ev = { k: Kind; t: number; m: number; v?: string; n?: string; s?: string; x?: number; y?: number; dx?: number; dy?: number; ms?: number; c?: number; frames?: number; late?: number; longestMs?: number; hz?: number; sp?: number; gap?: number; moves?: number; e?: string; at?: Spot[]; in?: Spot[]; ask?: number; wait?: number; tail?: number; up?: number; down?: number; fine?: number; sets?: number; by?: Array<Omit<Cause, 'stack'> & { at?: Spot[] }>; took?: Record<string, number> }

/** What the namer reads of an element: nothing that holds content. */
export type Named = { tagName: string; className?: unknown; getAttribute(name: string): string | null; parentElement: Named | null }

const TOKEN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/
const ID_LIKE = /\d{5}/
const token = (value: string | null | undefined) => (value && TOKEN.test(value) && !ID_LIKE.test(value) ? value : null)
const classes = (el: Named) => (typeof el.className === 'string' ? el.className.split(/\s+/) : []).map(token).filter((c): c is string => c !== null)
const CONTROL_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'LABEL'])
const CONTROL_ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'switch', 'checkbox', 'radio', 'slider', 'textbox', 'combobox', 'treeitem'])
const INPUT_TYPES = new Set(['text', 'search', 'password', 'email', 'number', 'checkbox', 'radio', 'range', 'file', 'color', 'date', 'time'])

function part(el: Named, most: number) {
  const tag = token(el.tagName.toLowerCase()) ?? 'x'
  const role = token(el.getAttribute('role'))
  const type = tag === 'input' ? el.getAttribute('type') : null
  return tag + classes(el).slice(0, most).map((c) => `.${c}`).join('') + (role ? `[role=${role}]` : '') + (type && INPUT_TYPES.has(type) ? `[type=${type}]` : '')
}

/** The control an event landed on, as the source names it, inside up to three things that hold it. */
export function nameOf(target: Named | null): string | undefined {
  if (!target) return undefined
  let control: Named = target
  for (let el: Named | null = target, depth = 0; el && depth < 6; el = el.parentElement, depth++) {
    if (CONTROL_TAGS.has(el.tagName) || CONTROL_ROLES.has(el.getAttribute('role') ?? '')) {
      control = el
      break
    }
  }
  const parts = [part(control, 3)]
  for (let el = control.parentElement; el && parts.length < 4; el = el.parentElement) {
    if (el.tagName === 'BODY' || el.tagName === 'HTML' || el.getAttribute('id') === 'root') break
    if (classes(el).length === 0 && !token(el.getAttribute('role'))) continue
    parts.unshift(part(el, 1))
  }
  return parts.join(' > ').slice(0, 200)
}

/** The kind of place a page address is: never which channel, thread or person. */
export function viewOf(hash: string, kindOf: (id: string) => string | undefined = () => undefined): string {
  if (hash === '#/inbox') return 'mentions'
  const page = /^#\/x\/([\w-]+)(?:\/[a-z-]+)?$/.exec(hash)?.[1]
  if (page) return `page:${token(page) ?? 'other'}`
  const chat = /^#\/c\/(\d+)(\?[^#]*)?$/.exec(hash)
  if (chat) return (kindOf(chat[1]!) ?? 'chat') + (chat[2]?.includes('board') ? ':board' : '')
  return hash === '' || hash === '#' || hash === '#/' ? 'home' : 'other'
}

// Which of its own a page shows, where its address does not say it.
let within: { page: string; view: string } | undefined
/** A page with more than one behind its address says which is open, by one of the words its extension has for
 *  them (`views`), and before its address changes. */
export function showsView(page: string, view: string) {
  if (within?.page === page && within.view === view) return
  within = { page, view }
  current?.moved()
}

// A press that stays within SLOP for HOLD_MS is a hold; let go before it is a tap; moved past SWIPE
// is a swipe along its longer axis. Thresholds as the app's own gestures use (a long press at 500 ms).
const SLOP = 10
const SWIPE = 30
export const HOLD_MS = 500
type Press = { x: number; y: number; t: number; far: boolean }
export type Gesture = { k: 'tap' | 'hold' | 'swipe'; s?: string; dx?: number; dy?: number; ms: number }

/** Sorts raw pointer events into taps, holds and swipes. Times in ms, positions in px. */
export class Gestures {
  private presses = new Map<number, Press>()
  down(id: number, x: number, y: number, t: number) {
    this.presses.set(id, { x, y, t, far: false })
  }
  move(id: number, x: number, y: number) {
    const p = this.presses.get(id)
    if (p && !p.far && Math.hypot(x - p.x, y - p.y) > SLOP) p.far = true
  }
  up(id: number, x: number, y: number, t: number): Gesture | null {
    const p = this.presses.get(id)
    if (!p) return null
    this.presses.delete(id)
    const dx = x - p.x, dy = y - p.y, ms = t - p.t
    if (Math.hypot(dx, dy) >= SWIPE) return { k: 'swipe', s: Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up', dx: Math.round(dx), dy: Math.round(dy), ms }
    // Went away and came back, or drifted: neither a tap nor a hold.
    if (p.far) return null
    return { k: ms >= HOLD_MS ? 'hold' : 'tap', ms }
  }
  cancel(id: number) {
    this.presses.delete(id)
  }
}

const FLUSH_MS = 10_000
const FLUSH_AT = 200
// Refused sends in a row before the mark by his name says recording has failed (one may be a hub restarting).
const REFUSED_MOST = 2
const WAITING_MOST = 2000
const SCROLL_END_MS = 150
// How long after his touch, wheel, press or key a scroll that starts is still his (a flick runs on).
const OWN_SCROLL_MS = 1500
// How long after a finger, a mouse button or a key of his went down a red note is still the answer to it.
const OWN_NOTE_MS = 3000
const KEYS_END_MS = 1000
// What a control says of itself: a tap that turned it has been answered, though no layer opened (a round face with its buttons out,
// a fold, a film that stops). Attributes alone, so nothing is measured. Of a message box it is where the caret stands, and only
// that it moved is kept, never where to.
const SAYS = ['aria-expanded', 'aria-pressed', 'aria-selected', 'aria-checked', 'aria-current']
const TURNS = `button, summary, video, audio, input, textarea, ${SAYS.map((a) => `[${a}]`).join(', ')}`
const stands = (el: Element) => el instanceof HTMLMediaElement ? String(el.paused) : el instanceof HTMLTextAreaElement ? `${el.selectionStart} ${el.selectionEnd}` : [...SAYS.map((a) => el.getAttribute(a)), el.localName === 'summary' && el.parentElement!.hasAttribute('open'), el instanceof HTMLInputElement && el.checked].join()
const LAYERS = 'dialog[open], [role="dialog"], [role="menu"], [role="listbox"], [aria-modal="true"]'
// What a "felt wrong" mark takes: the gestures of the seconds before it.
export const FELT_MS = 10_000
const felt = (r: FeltRecord): Omit<Ev, 'v'> =>
  'left' in r ? { k: r.kind, t: r.at, m: r.m, s: r.out, dy: r.left } :
  'out' in r ? { k: r.kind, t: r.at, m: r.m, s: r.out, dy: r.dy, sp: r.v, gap: r.gap, moves: r.moves } :
  'lost' in r ? { k: r.kind, t: r.at, m: r.m, ...(r.ms !== undefined && { ms: r.ms }), c: r.lost } : { k: r.kind, t: r.at, m: r.m, ms: r.ms, frames: r.frames, late: r.late, longestMs: r.longestMs, hz: r.hz, ...(r.held && { s: r.held }) }

/** A place in the app's own code: the script's name as built, its line and column. */
export type Spot = { f: string; l: number; c: number }
/** What is kept of something that could not be drawn. Never its message: that can quote what he wrote. */
export type Fault = { s: 'app' | 'part'; e: string; at: Spot[]; in: Spot[]; c?: number }

const FAULT_SPOTS = 3
// The app's own scripts, as Chromium ("at f (https://host/assets/x.js:1:2)") and WebKit ("f@https://host/assets/x.js:1:2") write them.
const spots = (stack: unknown, skip = 0): Spot[] =>
  typeof stack === 'string' ? [...stack.matchAll(/\/assets\/([\w-]+\.js)(?:\?[^:\s]*)?:(\d+):(\d+)/g)].slice(skip, skip + FAULT_SPOTS).map((m) => ({ f: m[1]!, l: Number(m[2]), c: Number(m[3]) })) : []

/** `s`: the whole app or one part of it. `at`: where it was thrown. `in`: the parts of the app it was in, the innermost first. `c`: the number React gives instead of its own words. */
export function faultOf(s: Fault['s'], error: unknown, parts?: string | null): Fault {
  const own = error instanceof Error ? error : null
  // A stack begins with the error's message, which could hold anything: only what follows it is read.
  const stack = own?.stack ?? '', said = own?.message ?? ''
  const react = /^Minified React error #(\d{1,4})\b/.exec(said)?.[1]
  return { s, e: token(own?.name) ?? 'other', at: spots(said && stack.includes(said) ? stack.slice(stack.indexOf(said) + said.length) : stack), in: spots(parts), ...(react && { c: Number(react) }) }
}

/** The same for him to read or pass on: "TypeError, thread, index-ab12cd34.js:1:2345". */
export const faultText = (f: Fault, view = viewOf(location.hash, placeKind)) =>
  [f.e + (f.c === undefined ? '' : ` ${f.c}`), view, ...[...f.at, ...f.in].map((p) => `${p.f}:${p.l}:${p.c}`)].join('\n')

type SendBatch = (batch: unknown, keepalive?: boolean) => Promise<{ on: boolean; gen?: number }>

/** The recorder: `start` listens and sends, `stop` ends both. One per page. */
export class Recorder {
  private waiting: Ev[] = []
  private dropped = 0
  private off: Array<() => void> = []
  private timer: number | undefined
  private readonly session = Math.random().toString(36).slice(2, 12).padEnd(8, '0')
  private readonly gestures = new Gestures()
  private app: string | undefined
  private layers = ''
  // The hub's generation these events belong to (src/telemetry.ts): it moves on when he erases.
  private gen: number | undefined
  private erasedThrough = -1
  private resetPending?: () => void
  // Sends the hub answered with a refusal or an error, one after another: at REFUSED_MOST the mark by his
  // name turns to failed (styles/03-user-panel.css), and the next batch the hub keeps turns it back.
  // Unreachable (offline, the hub away) is not a failure: the batches wait and go later.
  private refused = 0
  running = false

  constructor(private readonly send: SendBatch, private readonly view: () => string) {}

  /** `t` and `m`: when it happened, if not now (a gesture is timed from its touch). */
  add(e: Omit<Ev, 't' | 'm' | 'v'> & { t?: number; m?: number }) {
    // What began before he erased may be told only after: a gesture's measurement, a stroke whose glide ends later.
    if (!this.running || (e.m !== undefined && e.m <= this.erasedThrough)) return
    if (this.waiting.length >= WAITING_MOST) {
      this.waiting.shift()
      this.dropped++
    }
    this.waiting.push({ t: Date.now(), m: Math.round(performance.now()), ...e, v: this.view() })
    // The hidden event itself may fill a batch before its explicit flush.
    if (this.waiting.length >= FLUSH_AT) void this.flush(document.visibilityState === 'hidden')
  }

  /** Another view stands there, and no address told it. */
  moved() {
    if (this.view() !== this.lastView) this.addView()
  }
  private lastView = ''
  private lastHash = ''
  private addView() {
    this.lastView = this.view()
    this.lastHash = location.hash
    this.add({ k: 'view' })
  }

  /** The hub's generation, from its state and its event: a new one means he erased, and what waits here goes. */
  generation(gen: number | undefined) {
    if (gen === undefined || gen === this.gen) return
    if (this.gen !== undefined) {
      // Gesture measurements finish after their original action. Neither delayed
      // callbacks nor a later 'felt wrong' report may resurrect erased input.
      this.erasedThrough = Math.round(performance.now())
      this.resetPending?.()
      this.waiting = []
      this.dropped = 0
    }
    this.gen = gen
  }

  async flush(keepalive = false) {
    if (this.waiting.length === 0 || this.gen === undefined) return
    const gen = this.gen
    const events = this.waiting.splice(0, 500)
    const dropped = this.dropped
    this.dropped = 0
    try {
      const answer = await this.send({ gen: this.gen, session: this.session, sent: Date.now(), size: [innerWidth, innerHeight], app: this.app, dropped, events }, keepalive)
      this.answered(true)
      // Erased since this page last heard (the hub did not keep that batch): the rest goes too.
      if (this.gen !== gen) return
      this.generation(answer.gen)
      // Turned off on the hub since this page last heard.
      if (answer.on === false) this.stop()
    } catch (error) {
      this.answered(false, error)
      // Offline or the hub is away: they wait, the oldest going first when there are too many.
      if (!this.running || this.gen !== gen) return
      this.waiting.unshift(...events)
      this.dropped += dropped
      while (this.waiting.length > WAITING_MOST) {
        this.waiting.shift()
        this.dropped++
      }
    }
  }

  /** How a send went: kept, refused by the hub (an answer with an error status), or not answered at all. */
  private answered(kept: boolean, error?: unknown) {
    const status = (error as { status?: unknown } | undefined)?.status
    if (kept) this.refused = 0
    else if (typeof status === 'number' && status >= 400) this.refused++
    else return
    if (this.running) document.documentElement.dataset['recording'] = this.refused >= REFUSED_MOST ? 'failed' : 'on'
  }

  /** He marked that something felt wrong: the gestures of the last FELT_MS go to the hub at once, as one batch flagged so. */
  async feltWrong() {
    if (!this.running || this.gen === undefined) return
    const gen = this.gen
    const events = feltSince(FELT_MS).filter(r => r.m > this.erasedThrough).map((r) => ({ ...felt(r), v: this.view() }))
    try {
      const answer = await this.send({ gen: this.gen, session: this.session, sent: Date.now(), size: [innerWidth, innerHeight], app: this.app, dropped: 0, felt: 'wrong', events })
      if (this.gen !== gen) return
      this.generation(answer.gen)
      if (answer.on === false) this.stop()
    } catch {
      // Offline or the hub is away: the gestures themselves still go with the next batch.
    }
  }

  // One part that fails is drawn again with each change of it: each place is told once in the life of the page.
  private readonly told = new Set<string>()
  /** Something could not be drawn. Sent at once: his next step may be Reload. */
  fault(f: Fault) {
    const key = JSON.stringify(f)
    if (!this.running || this.told.has(key)) return
    this.told.add(key)
    this.add({ k: 'fault', ...f })
    void this.flush()
  }

  start() {
    if (this.running) return
    this.running = true
    document.documentElement.dataset['recording'] = 'on'
    void appReady.then((info) => (this.app = info ? [info.version, info.build && `build ${info.build}`, info.platform].filter(Boolean).join('; ') : undefined))
    type Events = WindowEventMap & DocumentEventMap
    const on = <K extends keyof Events>(type: K, fn: (e: Events[K]) => void, target: Window | Document = window) => {
      const listener = fn as EventListener
      target.addEventListener(type, listener, { capture: true, passive: true })
      this.off.push(() => target.removeEventListener(type, listener, { capture: true }))
    }
    const at = (e: { clientX: number; clientY: number }) => ({ x: e.clientX / Math.max(1, innerWidth), y: e.clientY / Math.max(1, innerHeight) })
    const named = (target: EventTarget | null) => nameOf(target instanceof Element ? (target as unknown as Named) : null)

    this.addView()
    // The page may have told its view before the address did.
    on('hashchange', () => { if (location.hash !== this.lastHash) this.addView() })

    // Taps, holds and swipes: where the press began, on what, and how it ended.
    const began = new Map<number, { n: string | undefined; x: number; y: number; on: Element | null; was: string }>()
    on('pointerdown', (e) => {
      this.gestures.down(e.pointerId, e.clientX, e.clientY, e.timeStamp)
      const on = e.target instanceof Element ? e.target.closest(TURNS) : null
      began.set(e.pointerId, { n: named(e.target), ...at(e), on, was: on ? stands(on) : '' })
    })
    on('pointermove', (e) => this.gestures.move(e.pointerId, e.clientX, e.clientY))
    on('pointerup', (e) => {
      const g = this.gestures.up(e.pointerId, e.clientX, e.clientY, e.timeStamp)
      const from = began.get(e.pointerId)
      began.delete(e.pointerId)
      if (g && from) this.add({ ...g, ms: Math.round(g.ms), n: from.n, x: from.x, y: from.y })
      const tap = g?.k === 'tap' ? this.waiting.at(-1) : undefined
      lifted = g?.k === 'tap' ? { tap, at: performance.now() } : undefined
      this.layersSoon(() => { if (tap?.k === 'tap' && from?.on?.isConnected && stands(from.on) !== from.was) tap.s = 'changed' })
    })
    // How long the system took from the lift to the press the page answers.
    let lifted: { tap: Ev | undefined; at: number } | undefined
    on('click', () => {
      if (lifted?.tap?.k === 'tap') lifted.tap.c = Math.round(performance.now() - lifted.at)
      lifted = undefined
    })
    on('pointercancel', (e) => {
      // The browser took the touch for a scroll or its own gesture: the scroll event tells the rest.
      this.gestures.cancel(e.pointerId)
      began.delete(e.pointerId)
    })

    // Scrolls: one event per run of scrolling of one list, with how far it went. The position is
    // read at the run's first event and at its end, never in between.
    // Only his own: a run starts on a list his last touch, wheel, press or key was in (a key with the
    // focus in it, or on the page itself), not on one the page moved after something else he did
    // (a list kept at its end as the box grows when he taps it).
    const scrolling = new Map<EventTarget, { n: string | undefined; top: number; left: number; t: number; end: number }>()
    const place = (target: EventTarget) => (target instanceof Element ? { top: target.scrollTop, left: target.scrollLeft } : { top: scrollY, left: scrollX })
    let input: { at: number; target: EventTarget | null } = { at: -1e9, target: null }
    let pressed = -1e9
    const his = (e: Event) => {
      input = { at: e.timeStamp, target: e.type === 'keydown' ? document.activeElement : e.target }
      if (e.type !== 'wheel') pressed = e.timeStamp
    }
    for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const) on(type, his)
    const ownList = (target: EventTarget, at: number) => {
      if (at - input.at > OWN_SCROLL_MS) return false
      if (!(target instanceof Element)) return true
      return input.target instanceof Node && (target.contains(input.target) || input.target === document.body)
    }
    on('scroll', (e) => {
      const target = e.target ?? document
      let run = scrolling.get(target)
      if (!run && !ownList(target, e.timeStamp)) return
      if (!run) scrolling.set(target, (run = { n: named(target), ...place(target), t: performance.now(), end: 0 }))
      clearTimeout(run.end)
      run.end = window.setTimeout(() => {
        scrolling.delete(target)
        const now = place(target)
        this.add({ k: 'scroll', n: run.n, dx: Math.round(now.left - run.left), dy: Math.round(now.top - run.top), ms: Math.round(performance.now() - run.t - SCROLL_END_MS) })
      }, SCROLL_END_MS)
    }, document)

    // The first two places of a write's stack are the watch's own.
    const strokes = watchStrokes(({ at, list, by, sp, ...s }) => this.add({ ...s, t: Math.round(Date.now() - performance.now() + at), m: Math.round(at), n: nameOf(list as unknown as Named), sp: Math.round(sp * 1000) / 1000, by: by.map(({ stack, ...b }) => ({ ...b, ...(stack && { at: spots(stack, 2) }) })) }))
    this.off.push(strokes.stop)
    // What iOS did with the same stroke (Glides.swift), told once the list is at rest. The hub keeps its numbers and drops the rest.
    const glide = (e: Event) => {
      const d = (e as CustomEvent<Omit<Ev, 'k' | 't' | 'm'> & { at: number }>).detail
      if (!d) return
      const { at, ...seen } = d
      this.add({ ...seen, k: 'native-glide', t: at, m: Math.max(0, Math.round(performance.now() - Date.now() + at)) })
    }
    window.addEventListener('vocorum:native-glide', glide)
    this.off.push(() => window.removeEventListener('vocorum:native-glide', glide))

    on('focusin', (e) => this.add({ k: 'focus', n: named(e.target) }))

    // How each of his gestures felt (perf.ts), as it is done.
    this.off.push(onFeel((r) => this.add(felt(r))))

    // The line that says who works went, or began again, in the middle of a run (run-line.ts).
    this.off.push(onLineFault((fault) => this.add({ k: 'run-line', ...fault })))

    // Each tap the app was asked to play in his hand (haptics.ts).
    // Told once it was played: kept at the moment it was asked for, so it stands in its order, and an erase meanwhile takes it.
    this.off.push(onTap(({ at, ...tap }) => this.add({ k: 'haptic', ...tap, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // A press on the microphone, once it records (app-mic.ts): kept at the press.
    this.off.push(onMicLive(({ at, ...live }) => this.add({ k: 'mic-live', ...live, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // One the app ended, or that never began (app-mic.ts).
    this.off.push(onMicEnd((end) => this.add({ k: 'mic-end', ...end })))
    this.off.push(onMicRest((rest) => this.add({ k: 'mic-rest', ...rest })))

    // He spoke over a voice in a call (voice.ts): kept at the moment it fell silent here.
    this.off.push(onVoiceCut(({ at, ...cut }) => this.add({ k: 'voice-cut', ...cut, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // A voice in a call stood still in the middle (voice.ts).
    this.off.push(onVoiceGap(({ at, ...gap }) => this.add({ k: 'voice-gap', ...gap, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // How long he waited for older messages, and how they went in (history-record.ts): kept as it began.
    this.off.push(onHistory(({ at, ...told }) => this.add({ ...told, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // What he reads moved by itself, and how many changes left it in its place (read-moved.ts).
    this.off.push(onRead(({ at, ...told }) => this.add({ ...told, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // What did not load, or waited for its turn on a busy line (load-record.ts).
    this.off.push(onLoadRecord(({ at, ...r }) => {
      const { el, ...told } = 'el' in r ? r : { ...r, el: undefined }
      this.add({ ...told, ...(el && { n: nameOf(el as unknown as Named) }), t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })
    }))

    // A red note came up (red-notes.ts): after a press of his, or by itself. Never its words.
    this.off.push(onRedNote((words) => this.add({ k: 'notice', s: performance.now() - pressed <= OWN_NOTE_MS ? 'pressed' : 'self', c: noteNumber(words) })))

    // A tap that came to nothing (dead-taps.ts): kept as the finger came down.
    this.off.push(onDeadTap(({ at, el, ...told }) => this.add({ ...told, n: nameOf(el as unknown as Named), t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // How long a chat he pressed took to stand, and the app's own start (chat-open.ts): kept at the press, and at the page's beginning.
    this.off.push(onOpened(({ at, ...told }) => this.add({ ...told, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // How much of a page's or a sheet's move was over at its first picture (first-picture.ts).
    this.off.push(onFirstPicture(({ at, el, ...told }) => this.add({ ...told, n: nameOf(el as unknown as Named), t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // How a film ran (film-watch.ts): kept at the press on Play.
    this.off.push(onFilmPlayed(({ at, ...played }) => this.add({ k: 'film', ...played, t: Math.round(Date.now() - (performance.now() - at)), m: Math.round(at) })))

    // Key presses as a count per burst, with the field they went to. Never which keys.
    let keys = 0, keysEnd = 0, keysIn: string | undefined
    on('keydown', (e) => {
      if (keys === 0) keysIn = named(e.target)
      keys++
      clearTimeout(keysEnd)
      keysEnd = window.setTimeout(() => {
        this.add({ k: 'keys', n: keysIn, c: keys })
        keys = 0
        this.layersSoon()
      }, KEYS_END_MS)
    })

    // WebKit can cancel ordinary fetches during either navigation event. Keep
    // the normal response and refusal handling for these final batches.
    on('visibilitychange', () => {
      this.add({ k: 'app', s: document.visibilityState === 'hidden' ? 'hidden' : 'shown' })
      if (document.visibilityState === 'hidden') void this.flush(true)
    }, document)
    on('pagehide', () => void this.flush(true))
    on('focus', (e) => e.target === window && this.add({ k: 'app', s: 'front' }))
    on('blur', (e) => e.target === window && this.add({ k: 'app', s: 'back' }))
    on('online', () => this.add({ k: 'network', s: 'online' }))
    on('offline', () => this.add({ k: 'network', s: 'offline' }))
    const more = (type: string, fn: (e: Event) => void) => {
      window.addEventListener(type, fn)
      this.off.push(() => window.removeEventListener(type, fn))
    }
    // The iPhone and iPad app says what the way out is now, as "up cellular,other" (Resumed.swift; "other" is a VPN).
    more('vocorum:network', (e) => this.add({ k: 'network', s: /\b(wifi|cellular)\b/.exec(String((e as CustomEvent<{ path?: string } | null>).detail?.path ?? ''))?.[1] ?? 'changed' }))
    more('vocorum:resumed', () => this.add({ k: 'app', s: 'resumed' }))

    let resized = 0
    on('resize', () => {
      clearTimeout(resized)
      resized = window.setTimeout(() => this.add({ k: 'resize', dx: innerWidth, dy: innerHeight }), 300)
    })

    // The keyboard: both ways the page learns of it mark the root (keyboard.ts).
    const root = document.documentElement
    let keyboard = root.dataset['kb'] === 'open' || root.dataset['keyboard'] === 'open'
    const watcher = new MutationObserver(() => {
      const up = root.dataset['kb'] === 'open' || root.dataset['keyboard'] === 'open'
      if (up === keyboard) return
      keyboard = up
      this.add({ k: 'keyboard', s: up ? 'up' : 'down' })
    })
    watcher.observe(root, { attributes: true, attributeFilter: ['data-kb', 'data-keyboard'] })
    this.off.push(() => watcher.disconnect())

    this.resetPending = () => {
      for (const id of began.keys()) this.gestures.cancel(id)
      began.clear()
      for (const run of scrolling.values()) clearTimeout(run.end)
      scrolling.clear()
      strokes.forget()
      clearTimeout(resized)
      clearTimeout(keysEnd)
      keys = 0
    }
    this.timer = window.setInterval(() => void this.flush(), FLUSH_MS)
  }

  // Which layers are open (menus, sheets, dialogs), looked at once after something he did.
  private layersSoon(also?: () => void) {
    const gen = this.gen
    window.setTimeout(() => {
      if (!this.running || gen !== this.gen) return
      also?.()
      const open = [...document.querySelectorAll(LAYERS)].map((el) => nameOf(el as unknown as Named)?.split(' > ').pop()).filter(Boolean).join(' ')
      if (open === this.layers) return
      this.layers = open
      this.add({ k: 'layer', n: open.slice(0, 200) || undefined, s: open ? 'open' : 'none' })
    }, 350)
  }

  stop() {
    if (!this.running) return
    this.running = false
    setShowTouches(false)
    delete document.documentElement.dataset['recording']
    for (const off of this.off) off()
    this.off = []
    clearInterval(this.timer)
    this.resetPending?.()
    this.resetPending = undefined
    this.waiting = []
    this.dropped = 0
  }
}

// Discord's channel types, as kinds of place.
const CHANNEL_KINDS: Record<number, string> = { 0: 'channel', 1: 'dm', 2: 'voice', 3: 'dm', 5: 'channel', 10: 'thread', 11: 'thread', 12: 'thread', 13: 'voice', 15: 'forum' }

type Place = { id: string; type: number }
type HubWord = { telemetry?: boolean; telemetry_gen?: number; hub_owner?: boolean; channels: Place[]; threads: Place[] } | null

/**
 * Records while the hub says its owner turned recording on, and this device is the owner's. `state`
 * is the hub's word as the store holds it, at load and when the owner changes it (the TELEMETRY
 * event); `subscribe` tells when it may have changed; `send` posts a batch to the hub.
 */
let current: Recorder | null = null
let placeKind: (id: string) => string | undefined = () => undefined

/** Keeps what is known of something that could not be drawn, while recording is on, and hands it back to show.
 *  Never throws: what broke the app may break this as well, and then the page that offers Reload would go too. */
export function fault(s: Fault['s'], error: unknown, parts?: string | null): string {
  try {
    const f = faultOf(s, error, parts), text = faultText(f)
    current?.fault(f)
    return text
  } catch { return '' }
}

// This device and this page only. Turning off recording also clears the opt-in.
let hideTouches: (() => void) | undefined
export const showingTouches = () => Boolean(hideTouches)
export function setShowTouches(on: boolean) {
  if (on && current?.running) hideTouches ??= displayTouches()
  else {
    hideTouches?.()
    hideTouches = undefined
  }
}

/**
 * He marked that what he just did felt wrong. The iPhone and iPad app calls it when he shakes the
 * device, as it tells the page of other things: window event "vocorum:felt-wrong", dispatched with
 * evaluateJavaScript (as "vocorum:resumed" and "vocorum:network" are, Resumed.swift). Only while
 * the owner's recording is on, as everything else here.
 */
export function feltWrong() {
  void current?.feltWrong()
}
if (typeof window !== 'undefined') window.addEventListener('vocorum:felt-wrong', feltWrong)

export function installTelemetry({ state, subscribe, send }: { state: () => HubWord; subscribe: (listener: () => void) => unknown; send: SendBatch }) {
  const kindOf = (id: string) => {
    const now = state()
    const channel = now?.channels.find((c) => c.id === id) ?? now?.threads.find((c) => c.id === id)
    return channel ? CHANNEL_KINDS[channel.type] : undefined
  }
  placeKind = kindOf
  const recorder = (current = new Recorder(send, () => { const view = viewOf(location.hash, kindOf); return within && view === `page:${within.page}` ? `${view}:${within.view}` : view }))
  const follow = () => {
    recorder.generation(state()?.telemetry_gen)
    if (state()?.telemetry === true && state()?.hub_owner === true) return recorder.start()
    recorder.stop()
    if (state()) forgetStart()
  }
  subscribe(follow)
  follow()
  return recorder
}
