// Does what he reads ever move by itself? A chat that leaps does so once in a day, in no film, so the list watches
// itself: with no hand of his on anything for half a second, the message he reads (reading-place.ts) must stand where it
// stood on the screen, and a list at its end must stay there, whatever comes in. Each time one does not is one event, with
// how far and what had just changed; and beside them how many changes left it in its place. Numbers only: never which chat.
import { fromEnd, type Following } from './follow.ts'
import { KEYBOARD_EVENT } from './keyboard.ts'
import { listen } from './perf.ts'
import { paneOf } from './scroller.ts'
import { unfolding } from './unfold.ts'

/** What had just changed. `scroll`: nothing had, the list alone went; `end`: it was to stay at its newest message, and is short of it. */
export const MOVED_BY = ['message', 'edit', 'picture', 'older', 'width', 'box', 'size', 'scroll', 'end'] as const
/** Where the changes were counted that moved nothing: further up, or at the newest message. */
export const HELD_AT = ['read', 'newest'] as const
/** `dy`: how far in px. `c`: how many more there were since the one told before, of which there is one a second at most. */
export type ReadRecord =
  | { k: 'read-moved'; at: number; s: (typeof MOVED_BY)[number]; dy: number; c?: number }
  | { k: 'read-held'; at: number; s: (typeof HELD_AT)[number]; c: number }

const HAND_MS = 500
const LONG_MS = 8000
// The keyboard, and what the page does as it has come or gone.
const KEYS_MS = 1000
// A move is told whole, with all that goes on from it.
const WHOLE_MS = 500
// A list that will not rest must not fill the record.
const ONE_MS = 1000
// More than a row's rounding.
const PX = 2

const listeners = new Set<(r: ReadRecord) => void>()
let hand = -1e9, off: Array<() => void> = []
const touched = () => { hand = Math.max(hand, performance.now()) }
/** Told each record. Nothing is watched while nobody listens. Returns what stops it. */
export function onRead(fn: (r: ReadRecord) => void) {
  if (!listeners.size) {
    const how = { capture: true, passive: true } as const, keys = () => { hand = performance.now() + KEYS_MS - HAND_MS }
    off = [...(['touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel'] as const).map((type) => listen(document, type, touched, how)),
      ...(['pointerdown', 'pointerup', 'keydown', 'keyup', 'input'] as const).map((type) => { document.addEventListener(type, touched, how); return () => document.removeEventListener(type, touched, how) })]
    window.addEventListener(KEYBOARD_EVENT, keys)
    off.push(() => window.removeEventListener(KEYBOARD_EVENT, keys))
  }
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
    if (!listeners.size) for (const stop of off.splice(0)) stop()
  }
}
const tell = (r: ReadRecord) => { for (const fn of listeners) fn(r) }

type Shown = ReadonlyArray<{ id: string }> | undefined
type Look = { w: number; h: number; tall: number; first?: string; last?: string; list: Shown }
type Why = Exclude<(typeof MOVED_BY)[number], 'scroll' | 'end'>

export class ReadWatch {
  private rows: Array<{ id: string; y: number }> = []
  private at: 'end' | 'free' | null = null
  private look?: Look
  private list: Shown
  private why?: { by: Why; at: number }
  private pictured = -1e9
  private moving?: { at: number; by: (typeof MOVED_BY)[number]; dy: number }
  // Until when it is his, or the chat's that puts him in his place.
  private from = 0
  private timer = 0
  private last = -1e9
  private waits = HAND_MS
  private more = 0
  private count = { read: 0, newest: 0 }
  private readonly pane: HTMLElement
  private readonly inner: HTMLElement
  private readonly follow: Following
  private readonly kept: () => string[]
  private readonly placing: () => boolean

  /** `inner`: all the rows. `kept`: the messages he reads, the one to keep first. `placing`: the chat is putting him in a place, or is not read. */
  constructor(pane: HTMLElement, inner: HTMLElement, follow: Following, kept: () => string[], placing: () => boolean) {
    this.pane = pane
    this.inner = inner
    this.follow = follow
    this.kept = kept
    this.placing = placing
    pane.addEventListener('load', this.loaded, true)
    // Before the record is sent off with it (telemetry.ts).
    document.addEventListener('visibilitychange', this.hides, true)
  }
  private loaded = () => { this.pictured = performance.now() }
  private put = () => {
    this.forget()
    this.flush()
  }
  private hides = () => {
    this.put()
    if (!document.hidden) this.again()
  }
  stop() {
    this.put()
    this.pane.removeEventListener('load', this.loaded, true)
    document.removeEventListener('visibilitychange', this.hides, true)
  }
  private flush() {
    for (const s of HELD_AT) if (this.count[s]) tell({ k: 'read-held', at: performance.now(), s, c: this.count[s] })
    this.count = { read: 0, newest: 0 }
  }
  private forget() {
    window.clearTimeout(this.timer)
    this.timer = 0
    this.at = null
    this.moving = undefined
    this.from = performance.now() + HAND_MS
  }

  /** The list has scrolled, or its messages have changed, and what keeps its place has done so. `list`: the messages it
   *  shows. `sized`: its size or the pane's is another, and that has been seen to as well. */
  seen(list: Shown, sized = false) {
    this.list = list
    if (!listeners.size) return
    const { pane, follow } = this, { state } = follow, now = performance.now()
    if (typeof state === 'object' || !pane.clientWidth || this.placing()) {
      this.forget()
      // Put in his place, he may read there a long time before anything comes in: that is to be judged from there. One
      // that is not on the screen is not asked after, and one whose hub is away ever less often.
      if (!document.hidden && pane.clientWidth && !pane.closest('[aria-hidden="true"]')) this.again(this.waits)
      return
    }
    this.waits = HAND_MS
    if (now - hand < HAND_MS || follow.moves || follow.reading(pane)) {
      // How far it had gone by itself is told; whether it would have come to its end nobody knows now.
      if (!this.moving || this.at === 'end') this.forget()
      return this.again()
    }
    if (now < this.from) return this.again()
    // What he pressed is on its way, and is measured once it is there.
    if (unfolding(pane)) return
    const was = this.look
    // A size not seen to yet: he is not shown it before it is.
    if (!sized && this.at && was && (was.w !== pane.clientWidth || was.h !== paneOf(pane) || was.tall !== this.inner.offsetHeight)) return
    const look = this.look = this.reads(), by = this.at && was ? this.changed(was, look, now) : undefined
    if (by) this.why = { by, at: now }
    if (!this.at || (this.at === 'free' && state === 'end')) return this.stands(state)
    if (this.moving) return this.on()
    const dy = this.gone()
    if (dy === null) return this.stands(state)
    if (Math.abs(dy) > PX) {
      const told = this.at === 'end' ? 'end' : this.why && now - this.why.at < HAND_MS ? this.why.by : 'scroll'
      window.clearTimeout(this.timer)
      this.moving = { at: now, by: told, dy }
      this.timer = window.setTimeout(this.over, WHOLE_MS)
      return
    }
    if (by) this.count[this.at === 'end' ? 'newest' : 'read']++
    if (this.at !== state) this.stands(state)
  }
  // Looks once more when his hand has been away for long enough, or the chat may have come to its place.
  private again(ms = 0) {
    if (this.timer) return
    this.timer = window.setTimeout(() => {
      this.timer = 0
      this.waits = Math.min(this.waits * 2, LONG_MS)
      if (this.pane.isConnected) this.seen(this.list, true)
    }, Math.max(hand + HAND_MS - performance.now(), this.from - performance.now(), ms) + 20)
  }
  private stands(state: 'end' | 'free') {
    this.at = state
    this.rows = state === 'end' ? [] : this.kept().flatMap((id) => {
      const y = this.y(id)
      return y === null ? [] : [{ id, y }]
    })
  }
  // How far off its place it is: at the end, the room under it.
  private gone(): number | null {
    if (this.at === 'end') return Math.max(0, fromEnd(this.pane))
    for (const { id, y } of this.rows) {
      const now = this.y(id)
      if (now !== null) return now - y
    }
    return null
  }
  private on() {
    const dy = this.gone()
    if (dy !== null && this.at === 'free' && Math.abs(dy) > Math.abs(this.moving!.dy)) this.moving!.dy = dy
  }
  private over = () => {
    const { moving } = this
    this.timer = 0
    this.moving = undefined
    if (!moving) return
    // At the end a moment short of it is the way there.
    const left = this.at === 'end' ? this.gone() ?? 0 : moving.dy
    this.at = null
    if (Math.abs(left) <= PX) return
    if (moving.at - this.last < ONE_MS) return void this.more++
    this.last = moving.at
    tell({ k: 'read-moved', at: moving.at, s: moving.by, dy: Math.round(left), ...(this.more && { c: this.more }) })
    this.more = 0
  }
  // Where it stands on the screen by the layout: the way it may be drawn on (rows-go.ts, follow.ts) goes there.
  private y(id: string) {
    const { pane } = this
    let el = pane.ownerDocument.getElementById(id), y = -pane.scrollTop
    if (!el || !pane.contains(el)) return null
    for (; el && el !== pane && pane.contains(el); el = el.offsetParent as HTMLElement | null) y += el.offsetTop
    return el === pane ? y : y - pane.offsetTop
  }
  private reads(): Look {
    const { pane, inner, list } = this
    return { w: pane.clientWidth, h: paneOf(pane), tall: inner.offsetHeight, first: list?.[0]?.id, last: list?.at(-1)?.id, list }
  }
  private changed(was: Look, now: Look, at: number): Why | undefined {
    if (was.w !== now.w) return 'width'
    if (was.h !== now.h) return 'box'
    if (was.first !== now.first) return 'older'
    if (was.last !== now.last) return 'message'
    if (was.tall === now.tall) return was.list !== now.list ? 'edit' : undefined
    return was.list !== now.list ? 'edit' : at - this.pictured < HAND_MS ? 'picture' : 'size'
  }
}
