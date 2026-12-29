// Who places the message list. One state, so the parts that scroll it (keeping a reader at the
// newest message, holding the view while history loads, the paging glide, a jump) cannot disagree:
//   'end'   the list: the reader is at the newest message and is kept there
//   'free'  the reader: they are somewhere else, and only they move the view
//   glide   a glide under way (paging keys, Jump to present), to the end or to a place
import { SLOP } from './gesture.ts'
import { begin, goesOn, reducedMotion, stillToGo, type Pace } from './motion.ts'
import { drawnAt } from './parts-go.ts'
import { unfolding } from './unfold.ts'
import { travellingList, travelOver } from './scroll-anchor.ts'
import { glide, TAP_GLIDE, type Glide } from './text.ts'
import { fits } from './window-fits.ts'
import { contentOf, drawnOn, drawOn, offTop, paneOf, roomIn } from './scroller.ts'

// `waits`: a glide to the end that starts in the render that draws the newest messages (arrive).
export type Follow = 'end' | 'free' | { glide: 'end' | 'place'; waits?: true }

// How far the list is from its end, and how close counts as being there.
const bottom = roomIn
export const fromEnd = (el: HTMLElement) => bottom(el) - el.scrollTop
const END_MARGIN = 3
// A wheel, a key or a finger let go of moves the list for a moment after its event (a wheel's
// smooth step, a fling's momentum); each scroll of that run carries it on by as much.
export const MOMENT = 200
// On an iPhone or iPad the system runs every glide itself, on past the edge and back, and writes its
// own offset over any the page sets meanwhile (with an iPad's trackpad, a page put in as the list
// met its top was drawn for one frame, then the view stood at the top of that page, which asked for the
// next: one stroke went through the whole chat). Nothing is placed there until the list has stopped.
export const SYSTEM_GLIDE = typeof CSS !== 'undefined' && CSS.supports('-webkit-touch-callout', 'none')
const atEdge = (el: HTMLElement) => !SYSTEM_GLIDE && el.scrollTop <= 0
// After Jump to present the end is the list's for this long, whatever moves the view, unless he
// puts a hand to it again: what is left of a fling he made before the press is not him leaving.
// While such moves keep coming it stays so, for no longer than TAKEN_MOST from the press.
const TAKEN = 1000
const TAKEN_MOST = 3000
// A list that sprang back over a page's place: how soon after, and from what height of the page on.
const SPRING_MS = 500
const SPRING_PX = 96
// A finger that came down so soon after the page wrote a place was there for the system before that place was.
const SLIP_MS = 150
// A jump in Discord, film by film (on a computer and on an iPhone). From near, it glides all
// the way. From further, the view is put a little short of where it is going in one frame and glides the
// last of the way: on a computer 2020 px in a pane of 842; on a phone 62 pt to the newest message, half
// the pane to any other.
export const NEAR = 2.4
const LAST = 62
const touch = () => fits('(pointer: coarse)')

// The keyboard trades list translation for scroll outside React. It must ask the
// same reader as the chat's layout and ResizeObserver paths before doing so.
const readers = new WeakMap<HTMLElement, Following>()
const ruled = new WeakSet<Element>()
/** These rules are its own (a chat, an agent's words as they come in): nothing else holds its place. */
export const followsByItself = (el: Element) => ruled.has(el)
/** He picks messages in this list. */
export const picking = (el: HTMLElement) => Boolean(el.parentElement?.classList.contains('picking'))
export const readingList = (el: HTMLElement) => readers.get(el)?.reading(el) ?? false
/** The room at the list's end was traded for the list's own lift (keyboard.ts): what he sees has not moved on the
 *  screen, and the offset that keeps it so is the list's, not a move of his. */
export const roomTraded = (el: HTMLElement, top: number) => { const f = readers.get(el); if (f) { f.scroll(el, top); f.traded = el.scrollTop } else el.scrollTop = top }
/** Brings what a key or a press leads to (a row, its edit box, a menu in it) into view, by the least way. `glides`: a press
 *  led to it, and he sees the way there. */
export function bringIntoView(target: Element, glides = false) {
  const list = target.closest<HTMLElement>('.chat-history')
  const f = list && readers.get(list)
  if (f) f.bring(list, target, glides)
  else target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
const goes = (run: Animation) => (run.effect as KeyframeEffect | null)?.getKeyframes().some((k) => 'transform' in k)
/** How far below its place a thing in a chat's list is drawn now: its row can be on its way, and what it is in there (rows-go.ts). */
function offPlace(el: HTMLElement, at: Element) {
  const row = [...el.firstElementChild?.children ?? []].find((r) => r.contains(at)) as HTMLElement | undefined
  if (!row) return 0
  // Read off the row itself: by the animation's clock WebKit's answer can be a frame off what it measures.
  let off = row.getBoundingClientRect().top - (el.getBoundingClientRect().top + row.offsetTop - el.scrollTop)
  for (let e: Element | null = at; e && e !== row; e = e.parentElement) if (e.getAnimations().some(goes)) off += new DOMMatrix(getComputedStyle(e).transform).m42
  return off
}
/** The same, while what came at the end glides in. */
export function loweredIn(at: Element) {
  const el = at.closest<HTMLElement>('.chat-history')
  return el && readers.get(el)?.lowered ? offPlace(el, at) : 0
}
/** What hangs from a thing in a chat (its menu) stands at that thing's own place, and goes there with the rows. */
export const goesWith = (at: Element, el: HTMLElement) => { const list = at.closest('.chat-history'); if (list) readers.get(list as HTMLElement)?.along(el) }
/** Whether the list keeps the reader at its newest message. */
export const followed = (el: Element) => readers.get(el as HTMLElement)?.state === 'end'
/** How far the list has to go for a field in it (a message edited where it stands) to be whole in view: now, or once the list
 *  has gone up by `up` and what is seen of it ends `less` higher. */
export function outOfView(el: HTMLElement, field: Element, up = 0, less = 0) {
  const view = el.getBoundingClientRect(), top = view.top + (readers.get(el)?.lift?.px ?? 0), box = (field.closest('.edit-box') ?? field).getBoundingClientRect()
  // Its row may still be on its way (the field opened just before): it is measured where it comes to stand.
  const off = offPlace(el, field), y = box.top - off - up, end = box.bottom - off - up, foot = view.bottom - less
  if (y < top) return Math.round(y - top) - 8
  return end > foot ? Math.round(Math.min(end - foot, y - top)) + 8 : 0
}
/** What stands in a chat changed what it says. For a moment it was less tall, and the browser fitted the offset to that: seen in
 *  the scroll event to come, just after a press, it looked like him leaving the end. */
export const endKept = (el: Element) => {
  const list = el.closest<HTMLElement>('.messages')
  if (list) readers.get(list)?.keep(list)
}
/** Glides the list by that much; it is kept at its newest message only if that is where it comes to rest. */
export const moveList = (el: HTMLElement, by: number) => readers.get(el)?.glideBy(el, by)
/** It glides to a message or its end, with more than `least` px to go. */
export function glides(el: HTMLElement, least: number) {
  const reader = readers.get(el)
  return typeof reader?.state === 'object' && Math.abs(reader.heading(el) - el.scrollTop) >= least
}
/** The list's top for what measures its rows: while what came glides in, the rows are drawn lower than they stand. */
export const listTop = (el: HTMLElement) => el.getBoundingClientRect().top + (readers.get(el)?.lowered ?? 0)
/** Where the list begins to be seen: one that stays lifted runs on under the header. */
export const seenTop = (el: HTMLElement) => listTop(el) + (readers.get(el)?.lift?.px ?? 0)
/** The keyboard's way up is over, and the list stands `px` above its place (keyboard.ts). It stays there, kept at its end
 *  or read further up: what is above stands under the header, where nobody sees it, and its way down lays nothing out
 *  and goes with the box, as Discord's. `room` gives it its place between the header and the box: once he reads so far
 *  up that its first rows would never come out from under the header, or before it is sent anywhere else. False: now. */
export function staysLifted(el: HTMLElement, px: number, room: () => void) {
  const reader = readers.get(el)
  if (!reader || (reader.state === 'end' ? !isEnd(el) : reader.state !== 'free') || el.scrollTop < px) return false
  reader.lift = { px, room }
  return true
}
/** The keyboard moves the list again, from where it stands. */
export function movesAgain(el: HTMLElement) {
  const reader = readers.get(el)
  if (reader) reader.lift = undefined
}
export const isEnd = (el: HTMLElement) => readers.get(el)?.atEnd(fromEnd(el)) ?? (fromEnd(el) <= END_MARGIN)

// React also delivers wheels from portals and from scrollers inside a row.
// Let the browser do any chaining at an edge. Only the list that can move in
// this direction needs to interrupt its glide or prepare another page.
export function wheelOn(list: HTMLElement, target: EventTarget, dy: number) {
  if (!dy || !(target instanceof Element) || !list.contains(target)) return false
  for (let el: Element | null = target; el && el !== list; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight) continue
    const style = getComputedStyle(el)
    if (!/auto|scroll/.test(style.overflowY)) continue
    if (style.overscrollBehaviorY === 'contain' || style.overscrollBehaviorY === 'none') return false
    if (dy < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight) return false
  }
  return true
}

export class Following {
  state: Follow = 'end'
  // Where the list last put or saw the view. A scroll event can come after the pane changed
  // again (the list's own catch-up, or the browser fitting the position to a shorter list,
  // then the typing line taking room): only a move up from here is the reader leaving the end.
  at = 0
  // The view was given to the reader while still at the end (a jump about to scroll away from
  // it). That scroll's first events find it within the end's few px: they are not an arrival there.
  private leaving = false
  private motion: Glide = { frame: 0, to: 0 }
  // His own hand on the list: a finger or a mouse button held on it, and until when a wheel, a key,
  // a status bar tap or a finger just let go of still moves it.
  private held = false
  private downAt = 0
  private pressed?: { row: HTMLElement; top: number; scroll: number }
  private coasting = false
  // His fling, until it is known to have stopped (coasts). `coasting` is while the list yields to it.
  private fling?: { quiet: number }
  // The finger just lifted had gone somewhere: the list may glide on from it, whichever way that was.
  private slid = false
  /** How many times he put a hand to the list: a finger, a wheel's step, a key, a throw. */
  hands = 0
  // Why the view was last let go of the end: what Jump to present says of a press that did not stay there.
  lost: 'his' | 'moved' | 'rows' | 'jump' = 'his'
  private pane?: HTMLElement
  private correction?: number
  /** Where the list stood as the keyboard last put it right (roomTraded): its new height moves it no more. */
  traded?: number
  /** Set while the list stays lifted (staysLifted). */
  lift?: { px: number; room: () => void }
  // Not under his finger or its throw: the keyboard goes down with that drag, the list with it, and this has nothing left to do.
  private takeRoom(now = false) {
    const lift = this.lift
    if (!lift || (!now && (this.held || this.fling || !this.pane || this.pane.scrollTop >= lift.px))) return
    this.lift = undefined
    lift.room()
  }
  bind(el: HTMLElement) {
    this.pane = el
    readers.set(el, this)
    const swaps = this.swaps = new MutationObserver((changes) => this.swapped(el, changes))
    swaps.observe(el, { childList: true, subtree: true })
    return () => {
      swaps.disconnect()
      this.swaps = undefined
      this.risen()
      this.pending?.done()
      window.clearTimeout(this.correction)
      window.clearTimeout(this.fling?.quiet)
      this.fling = undefined
      this.pressed = undefined
      this.pane = undefined
      this.lift = undefined
      readers.delete(el)
    }
  }
  // A row taken out, with another put in its place in the same step (the older messages' button for their outlines and
  // back, a message drawn anew) or the next one taking over its room (the New messages line), leaves the end where it
  // was. WebKit can still fit the offset to the list as it was between the two, and leaves it there: 9 to 80 px short of
  // the newest message, which its scroll event would then tell as a move of his. Heard before that event and before the
  // next frame. A list further from its place than what was put in or took over is tall was moved by assistive technology
  // or a script: that scroll event is still to come, and is his. So is a move under his hand, unless that goes down.
  private swapped(el: HTMLElement, changes: MutationRecord[]) {
    if (!changes.some((c) => c.removedNodes.length)) return
    if (this.state === 'free' || this.held || (this.moves && !this.down)) return
    if (contentOf(el) > this.size.content || paneOf(el) !== this.size.pane) return
    const to = Math.min(this.at, bottom(el)), lost = to - el.scrollTop
    if (lost <= 0) return
    let put = 0
    const margins = (box: HTMLElement) => {
      const { marginTop, marginBottom } = getComputedStyle(box)
      return parseFloat(marginTop) + parseFloat(marginBottom)
    }
    for (const change of changes) {
      for (const node of change.addedNodes) {
        const box = node instanceof HTMLElement ? node : node.parentElement
        if (box?.isConnected) put += box.offsetHeight + margins(box)
      }
      // Only a row's room is taken over: the hover's bar goes from a message in the moment of his first step.
      if (!change.removedNodes.length || change.target !== el.firstElementChild) continue
      for (const next of [change.previousSibling, change.nextSibling]) if (next instanceof HTMLElement && next.isConnected) put += margins(next)
    }
    if (lost <= put + 1) this.scroll(el, to)
  }
  private swaps?: MutationObserver
  // Whoever asks where he is in the render that made the change asks before it is heard.
  private heard(el: HTMLElement) {
    if (el === this.pane && this.swaps) this.swapped(el, this.swaps.takeRecords())
  }
  private his = 0
  // His hand sent the list down, toward the newest message, and has not turned since.
  private down = false
  // It was a press: what is left of it is no way of the list.
  private press = false
  private wheel: false | 'armed' | 'moving' = false
  private panEnded = false
  /** The glide was ended at the list's top for a page that is here (ranOut). */
  cut = false
  private pending?: { ready: Promise<void>; done: () => void; check: () => void; here: boolean }
  // Until when Jump to present has the list (TAKEN), and the frames for which it has switched the
  // list's own scrolling off to end a fling (toPresent).
  private taken = 0
  private takenMost = 0
  private stilled = 0
  // A finger that went down on the list itself: where, where it is now, and the touchmove that
  // set it moving. Its drag sends the keyboard down once (Chat.tsx), as Discord's on-drag dismissal
  // does: on its first scroll of the list, or, where the list cannot go its way (at an end), once
  // it has moved past the slop up or down. A finger that has not moved is a tap, whatever the list
  // does under it; one that moves sideways (a swipe back, to the members) is not a drag of the list.
  private finger: { x: number; y: number; dx: number; dy: number; from: number; moved?: { timeStamp: number }; done?: true } | null = null
  // The list's size and its content's when it last looked. A scroll event without his hand behind
  // it, after either changed, is the page's layout (the box fitting itself, a line appearing, the
  // keyboard): it never detaches. One with nothing changed came from no layout: assistive
  // technology or a script moving the view for him, which is his.
  private size = { pane: 0, content: 0 }
  private look(el: HTMLElement) {
    this.size = { pane: paneOf(el), content: contentOf(el) }
  }

  hold(down: boolean, finger?: { clientX: number; clientY: number; target?: EventTarget | null }) {
    // What he puts his finger or the pointer on stays under it, also while it glides in: the way that is left
    // is the list's from here, and goes on as he lifts (lifted).
    if (down && this.pane) this.takeOver(this.pane)
    // While a finger rests on a message, a row above can gain or lose height
    // (for example, its first reaction). Keep the actual pressed row in place.
    const row = down && finger?.target && finger.target instanceof Element ? finger.target.closest<HTMLElement>('.message') : null
    this.pressed = row && this.pane?.contains(row) ? { row, top: row.offsetTop, scroll: this.pane.scrollTop } : undefined
    // Chromium can anchor to the bottom itself after a long answer shrinks and
    // starts wrapping again. That moves the reader even without a scroll write.
    this.pane?.toggleAttribute('data-held', down)
    this.coasting = !down && this.finger !== null && this.upright() && Math.abs(this.finger.dy) > SLOP
    // A finger on the list stops a fling. One that lifts may leave one: also where the page, standing still,
    // was told of none of its moves.
    this.slid = !down && this.finger !== null && Math.hypot(this.finger.dx, this.finger.dy) > SLOP
    if (down) {
      this.hands++
      this.downAt = performance.now()
    }
    window.clearTimeout(this.fling?.quiet)
    this.fling = !down && this.finger && (this.coasting || (this.pane && this.pane.scrollTop !== this.finger.from)) ? { quiet: 0 } : undefined
    if (this.fling) this.coasts()
    this.held = down
    this.finger = down && finger ? { x: finger.clientX, y: finger.clientY, dx: 0, dy: 0, from: this.pane?.scrollTop ?? 0 } : null
    this.touched()
    this.press = true
    if (!down) this.pending?.check()
    if (!down && this.pane) this.lifted(this.pane)
    if (!down && this.state === 'free') this.takeRoom()
  }
  // A finger that stopped the glide to the newest message, or lay on the list as an answer landed, and
  // lifts without having moved the list up or down (a tap, a swipe back to the channels) has not left
  // the end: the list goes the rest of the way (before, the arrow sometimes landed short
  // of the latest: a swipe back came down as the glide ended).
  private lifted(el: HTMLElement) {
    if (this.rising?.waits) {
      delete this.rising.waits
      this.rising.runs.forEach((run) => run.play())
    }
    if (fromEnd(el) < -1) this.correctAfterLift(el)
    else if (this.state === 'end' && fromEnd(el) > 1 && !this.reading(el)) this.glide(el, 'end', true)
  }
  // WebKit can leave the viewport past a shortened list without another resize.
  // Wait for the last momentum scroll, then correct only an actual overrun.
  private correctAfterLift(el: HTMLElement) {
    window.clearTimeout(this.correction)
    this.correction = window.setTimeout(() => {
      if (this.held || this.pane !== el || fromEnd(el) >= -1) return
      if (performance.now() < this.his) return this.correctAfterLift(el)
      this.keep(el)
    }, MOMENT)
  }
  // The system runs a fling without the page. While the page stands still (an agent's steps coming in) it is told of
  // none of its scrolls, and that silence was taken for the fling's end: the arrow pressed then stopped nothing, and
  // the fling went on writing its own offset for three seconds, over three presses. It is over
  // after a moment's silence only if the page has then drawn two frames and the list has not moved.
  private coasts() {
    const fling = this.fling!
    window.clearTimeout(fling.quiet)
    fling.quiet = window.setTimeout(() => {
      const quiet = fling.quiet, at = this.pane?.scrollTop
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (this.fling !== fling || fling.quiet !== quiet) return
        if (this.pane?.scrollTop !== at) return this.coasts()
        this.fling = undefined
        this.pending?.check()
        if (this.state === 'free') this.takeRoom()
      }))
    }, MOMENT)
  }
  /** A move of the finger held on the list. Returns the drag's first move when the list cannot
   *  scroll the way the finger goes and it has gone past the slop, mostly up or down. */
  moved(el: HTMLElement, e: { timeStamp: number; touches: ArrayLike<{ clientX: number; clientY: number }> }) {
    const f = this.finger, t = e.touches[0]
    if (!f || f.done || !t) return undefined
    f.moved ??= e
    f.dx = t.clientX - f.x
    f.dy = t.clientY - f.y
    if (e.touches.length !== 1 || Math.hypot(f.dx, f.dy) > SLOP) this.pressed = undefined
    if (Math.abs(f.dy) <= SLOP || !this.upright()) return undefined
    // Up the screen shows newer messages, of which there are none at the end; down shows older, none at the top.
    if (f.dy < 0 ? fromEnd(el) >= 1 : offTop(el)) return undefined
    f.done = true
    return f.moved
  }
  private upright = () => Boolean(this.finger && Math.abs(this.finger.dy) > Math.abs(this.finger.dx))
  // The hand on the list has not moved it: it rests, or goes sideways (an iPhone scrolls the list a few px
  // under a slanted swipe back).
  private resting = (el: HTMLElement) => this.held && (el.scrollTop === this.at || Boolean(this.finger && Math.abs(this.finger.dx) > Math.abs(this.finger.dy)))
  // His hand on the list now: a finger down, or a wheel, a trackpad's two fingers or a key within the
  // moment (a trackpad's own glide goes on sending its wheel events, each a nudge). On iOS a write of the
  // offset by script ends the native glide there, so no automatic write is made meanwhile.
  handOn() {
    return this.held || performance.now() < this.his || Boolean(this.coasting && this.fling)
  }
  /** The finger on the list goes sideways: a swipe to the side or back, under which an iPhone moves the list a few px. */
  get aside() {
    return this.held && this.finger !== null && Math.abs(this.finger.dx) > Math.abs(this.finger.dy)
  }
  /** His hand moves the list, or holds it, or it still goes on from there. A press that is over is none of these. */
  get moves() {
    return this.held || ((!this.press || this.coasting) && this.handOn())
  }
  /** `wheel`: a wheel, and whether it goes down. `sent`: the system runs the list to its top now. A write on the way would
   *  stop it there. */
  nudge(wheel: boolean | 'down' = false, sent = false) {
    this.takeRoom(sent)
    this.hands++
    this.touched(Boolean(wheel))
    this.down = wheel === 'down'
  }
  private touched(wheel = false) {
    if (!this.rising?.waits) this.risen()
    if (wheel) this.coasting = false
    this.panEnded = false
    this.press = false
    this.down = false
    this.wheel = wheel && (this.wheel === 'moving' && this.handOn() ? 'moving' : 'armed')
    this.his = performance.now() + MOMENT
    // His hand again (a wheel, a key, a finger; a scroll that carries one of them on): no longer Jump to present's.
    this.taken = 0
  }

  // A wheel can leave the reader a fraction of a pixel above the end.
  // Keep that distinction when a later resize or keyboard move places the list.
  atEnd(distance: number, moving = false) {
    return distance <= (this.wheel && (moving || this.state === 'free') ? 0 : END_MARGIN)
  }

  // A wheel can open a gap without moving the list. A neighbour of a
  // deleted row still needs to stay in place immediately in that case.
  wheelMoved(el: HTMLElement) {
    return this.pane === el && this.wheel && (this.wheel === 'moving' || el.scrollTop !== this.at)
  }

  // WebKit continues a trackpad pan or drag in the coordinates it started on.
  // Fetch ahead, but insert rows only once the pan stops or, where the page may place
  // the list under it, runs out of rows.
  // A resting finger waits for lift, and any finger's glide for its end: after a slanted swipe, more sideways than up,
  // iOS glides on too, and wrote its own offset over the page's place. That read as his next move up, and asked for the
  // next page: eleven of them ran by in a second and a half. Wheel input and its momentum share the
  // normal input lifetime, including when each step gets its own scrollend.
  // `here`: the page is here and only waits for this.
  beforePrepend(el: HTMLElement, here = false) {
    if (this.pane !== el || atEdge(el) || (here && this.ranOut(el))) return
    // The list's own run to its top: placing it for the page would stop it on the way.
    const run = travelOver(el)
    if (run) return run
    if (this.panEnded) return
    // The loading rows and the real rows may arrive in the same pan.
    if (this.pending) {
      this.pending.here ||= here
      return this.pending.ready
    }
    const remaining = () => this.fling ? Math.max(this.his - performance.now(), MOMENT) : this.wheel || this.coasting || this.slid ? this.his - performance.now() : 0
    if (!this.finger && remaining() <= 0) return
    let timer: number | undefined, release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const done = () => {
      window.clearTimeout(timer)
      el.removeEventListener('scrollend', ended)
      this.pending = undefined
      release()
    }
    // A desktop wheel can end once per step. Releasing on that event lets
    // the loading rows render between the next wheel and its native movement.
    // A finger's fling, in contrast, has a definite end after lift.
    const ended = () => {
      if (this.finger || this.wheel) return
      // The same end releases the page and lets its loading rows hold
      // the view, even if the last native scroll was only a frame ago.
      this.coasting = false
      this.panEnded = true
      done()
    }
    const check = () => {
      window.clearTimeout(timer)
      if (this.finger) return
      const left = remaining()
      if (left <= 0 || atEdge(el) || (this.pending?.here && this.ranOut(el))) return done()
      timer = window.setTimeout(check, left)
    }
    this.pending = { ready, done, check, here }
    el.addEventListener('scrollend', ended)
    check()
    return ready
  }

  // An iPhone's list that met its top with the page above it here already, and no finger on it: who goes up flicks again
  // before it has come to rest, and the page waited, for as long as he went on, with the V over nothing. The glide has
  // nowhere to go: it is ended here, so that it does not write its own offset over the page's place.
  private ranOut(el: HTMLElement) {
    if (!SYSTEM_GLIDE || this.held || this.finger || this.wheel || offTop(el) || !this.fling) return false
    this.still(el)
    return this.cut = true
  }

  // A pressed mouse or finger, a fling and a selection keep their own place.
  // A wheel also stops following, but a row that changes above the reader
  // during a wheel can still be accounted for once the wheel has stopped.
  holding(el: HTMLElement) {
    return this.held || this.keeping(el)
  }
  private keeping(el: HTMLElement) {
    const selection = el.ownerDocument?.getSelection()
    return (this.coasting && this.handOn()) ||
      Boolean(selection && !selection.isCollapsed && el.contains(selection.anchorNode))
  }

  // A stream can grow without a scroll event. Yield before the first automatic
  // write, including a footer resize in the same frame. An ordinary tap with no
  // growth leaves follow intact. A selection can outlive the finger that made it.
  // Under a hand that has not moved the list nothing is written, and the end stays its place (lifted).
  // Messages he picks stay under his hand too: what comes at the end does not move them. What changes above
  // them is put right as for any reader.
  // `pane`: asked for the list's own size. A phone he turns while he picks is no hand on the list: he keeps his place in it.
  reading(el: HTMLElement, pane = false) {
    this.heard(el)
    // A wheel can have moved before its scroll event arrives. A wheel at the lower
    // limit that did not move this list leaves it following the newest message.
    const wheeled = this.wheel && (this.state === 'free' || el.scrollTop < this.at)
    const left = (this.held && !this.resting(el)) || this.keeping(el) || (!pane && picking(el)) || (wheeled && this.handOn())
    if (left && fromEnd(el) > (wheeled ? 0 : 1)) this.release('his')
    return left || this.held
  }
  /** At the newest message, or on the way there: until his hand moves the list. */
  get toEnd() {
    return this.state === 'end' || (typeof this.state === 'object' && this.state.glide === 'end')
  }

  // Every scroll the list makes itself goes through here.
  scroll = (el: HTMLElement, top: number) => {
    // Keep the requested position inside the current list even during a fling.
    el.scrollTop = Math.max(0, Math.min(top, bottom(el)))
    this.at = el.scrollTop
    this.look(el)
  }

  // An iPhone's list goes on past its top and springs back, and tells nothing of that way. What goes in above meanwhile finds
  // it at rest, and the spring then writes its own offset over the place the page has just given it: he was a page further
  // up, at the top once more, and that asked for the next.
  private put?: { from: number; to: number; hands: number; at: number; page: boolean }
  /** Older messages went in, or (`page` false) the outlines of those on their way: the list stands this much further down. */
  landed(el: HTMLElement, by: number, page = true) {
    const at = el.scrollTop, before = this.put
    this.scroll(el, at + by)
    // One right after another: the spring takes them back together.
    const from = before && before.to === at && before.hands === this.hands && performance.now() - before.at < SPRING_MS ? before.from : at
    this.put = SYSTEM_GLIDE && !this.held ? { from, to: this.at, hands: this.hands, at: performance.now(), page } : undefined
  }
  /** A finger was on the list already as the page gave it the place of what went in, and the page had not heard of it: the
   *  system goes on from where the list stood, and what he reads is that far further down. Returns how far. */
  refused(el: HTMLElement) {
    const put = this.put
    if (!put || this.at !== put.to || this.hands !== put.hands + 1 || this.downAt < put.at || this.downAt - put.at > SLIP_MS || (!this.held && performance.now() - put.at > SPRING_MS)) return 0
    const by = put.to - put.from, went = this.held ? this.finger?.dy ?? 0 : 0
    if (by < SPRING_PX || el.scrollTop + went > put.from + by / (this.held ? 2 : 4)) return 0
    this.put = undefined
    return by
  }
  /** Set while what went in above him has no room yet (reading-place.ts): gives it, before he is sent anywhere. */
  room?: () => void
  /** The list was laid out anew, and all he sees stands where it did. */
  laid(el: HTMLElement) {
    this.at = el.scrollTop
    this.look(el)
  }
  /** The place of what went in is given again, and the way of the list's own ends here. */
  private putAgain(el: HTMLElement) {
    const put = this.put
    if (!put?.page || this.held || this.hands !== put.hands || performance.now() - put.at > SPRING_MS) return false
    // In one step, and nearly all of the way back: no finger does that.
    const by = put.to - put.from
    if (this.at !== put.to || by < SPRING_PX || el.scrollTop > put.from + by / 4) return false
    this.still(el, true)
    this.landed(el, by)
    return true
  }

  // The view is the reader's or the list's by where it is now, or as the caller knows it to be.
  settle(el: HTMLElement, state: 'end' | 'free' = isEnd(el) ? 'end' : 'free') {
    this.risen()
    if (state === 'free') this.takeRoom()
    this.still(el)
    this.state = state
    this.at = el.scrollTop
    this.look(el)
    this.leaving = state === 'free' && isEnd(el)
  }

  // No longer kept at the end: he asked for older history, a gap opened or is being loaded,
  // a jump is on its way. A glide goes on.
  release(why: Following['lost'] = 'rows') {
    this.risen()
    if (this.state !== 'end') return
    this.state = 'free'
    this.lost = why
    this.takeRoom()
  }
  // His move toward older messages asked for them. It can be ahead of its scroll event.
  leave(el: HTMLElement) {
    this.heard(el)
    if (!isEnd(el) && !this.resting(el)) this.release('his')
  }

  // Rows went in above him. An offset short of the list's own is a move of his whose scroll event is still to come.
  above(el: HTMLElement) {
    this.heard(el)
    if (el.scrollTop < this.at - 1 && !this.resting(el)) this.release(this.handOn() ? 'his' : 'moved')
  }

  // A row has updated on its own. ResizeObserver runs after frame callbacks. Close
  // the gap now, unless the reader has already moved up and scroll has yet to fire.
  grew() {
    const el = this.pane
    if (el && this.state === 'end' && el.scrollTop >= this.at && contentOf(el) > this.size.content) this.keep(el)
  }

  // A reader at the end stays there, through new messages and changes of size. Also when the view
  // stands past the end: a list that got shorter under it (its old pages let go on reaching the
  // newest, a line taken back) is fitted by WebKit only while no touch on it counts as under way,
  // and otherwise keeps the view where it was, below the newest message with nothing drawn, until
  // the page places it. A finger or a fling that pulls the list past its end is his, and left to him.
  keep(el: HTMLElement) {
    ruled.add(el)
    this.heard(el)
    const pressed = this.pressed
    if (pressed && el === this.pane) {
      if (el.scrollTop !== pressed.scroll || !el.contains(pressed.row)) this.pressed = undefined
      else {
        const top = pressed.row.offsetTop
        if (top !== pressed.top) {
          this.scroll(el, pressed.scroll + top - pressed.top)
          pressed.top = top
          pressed.scroll = el.scrollTop
        }
      }
    }
    if (typeof this.state === 'object' && this.state.waits) return this.lastOfTheWay(el)
    // On its run to the top (his tap on the status bar) nothing holds it at the end it is just leaving.
    if (this.state !== 'end' || travellingList(el)) return
    const from = fromEnd(el)
    // A resize can see even a fractional departure before the browser sends
    // scroll. Never record that new position as our own before yielding it.
    if (from > 0 && this.reading(el)) return
    if (from > 1) return this.scroll(el, bottom(el))
    if (from < -1 && !this.held) {
      // A jump can discard older pages while the previous scroll is still
      // coasting. If the old position no longer exists, waiting for momentum
      // to stop leaves a blank pane. Keep genuine edge bounce under the hand.
      const cut = contentOf(el) < this.size.content && this.at > bottom(el) + 1
      if (cut || performance.now() >= this.his) return this.scroll(el, bottom(el))
      if (this.pane === el) this.correctAfterLift(el)
    }
    this.at = el.scrollTop
    this.look(el)
  }

  /** His press has made the list so short that where it stood is past its end: it stands at its end. WebKit takes that end by a
   *  height the rows had only on their way there, and was some px short of it. One that holds what he sees by itself knows better. */
  cutShort(el: HTMLElement) {
    if (this.state !== 'free' || this.pane !== el || (CSS.supports('overflow-anchor', 'auto') && !touch())) return
    if (el.scrollHeight < this.size.content && this.at > bottom(el) && fromEnd(el) >= 1) this.scroll(el, bottom(el))
  }

  // What comes at the end of the chat glides in. The list is at its end at once, as ever, and he is
  // kept there: only the picture of the rows in view comes up to it, from where they stood. The next one on the way
  // goes on from where they are, so many are one move, never from further than the pane is tall: what is higher comes in whole.
  // `foot`: how much of that is the foot's way, which goes for all that stands over it. `waits`: held where they are under his
  // finger (takeOver).
  private rising?: { by: number; foot: number; runs: Animation[]; clock: KeyframeAnimationOptions & Pace; end: () => void; waits?: true }
  private hung = new Set<HTMLElement>()
  /** How far below their place the rows are drawn now. */
  get lowered() {
    // A row that left the page on the way has given up its effect (let-go.ts): the others go on by the same clock. Read as it
    // is drawn, for the list is placed by that: in WebKit the clock is ahead of it, most as the way ends.
    const on = this.rising?.runs.find((run) => run.effect)?.effect as KeyframeEffect | undefined
    if (!on?.target) return 0
    return 'transform' in on.getKeyframes()[0]! ? drawnAt(on.target) : parseFloat(getComputedStyle(on.target).translate.split(' ')[1] ?? '') || 0
  }
  /** The clock they go by, for what goes against them (rows-go.ts). */
  get pace(): Pace | undefined { return this.rising?.clock }
  /** Whether what comes at the end glides in now: not under his hand, nor where nobody sees it. */
  private rises(el: HTMLElement) {
    return this.state === 'end' && !this.moves && !this.reading(el) && !reducedMotion() && document.visibilityState === 'visible' && !el.closest('[aria-hidden="true"], [data-covered]') && !unfolding(el)
  }
  /** The list has just been kept at its end, and that moved what he sees up by `by`, or down where something went.
   *  `beside`: what goes with what comes in under the foot. `footed`: the foot went up too in that moment, by so much more, in this time
   *  and curve, or by the rows' own where those are on their way already. */
  rise(el: HTMLElement, by: number, beside?: (by: number, clock: KeyframeAnimationOptions) => Animation | undefined, footed?: { by: number; pace: Pace }): boolean {
    const rows = el.firstElementChild, { by: more, pace } = footed ?? { by: 0, pace: undefined }, all = by + more
    if (this.rising?.waits) this.risen()
    if (Math.max(Math.abs(all), Math.abs(more)) < 1 || fromEnd(el) > 1 || !(rows instanceof HTMLElement) || !this.rises(el)) return false
    const before = this.rising?.runs.find((run) => run.effect), { left, ms } = before ? stillToGo(before) : { left: 0, ms: 0 }, foot = (this.rising?.foot ?? 0) * left + more
    // A message that is coming in keeps its time, whatever he calls up in the foot meanwhile.
    const on = (before && goesOn(before, this.rising!.by, all, pace ? Math.max(pace.duration, ms) : TAP_GLIDE.ms)) ?? { way: all, ...(pace ?? { duration: TAP_GLIDE.ms, easing: 'ease-in-out', began: null }) }
    this.risen()
    const over = this.lift?.px ?? 0, most = el.clientHeight - over, way = Math.max(-most, Math.min(on.way, most)), view = el.getBoundingClientRect()
    if (Math.max(Math.abs(way), Math.abs(foot)) < 1) return false
    const moves: Element[] = []
    for (let row = rows.lastElementChild as HTMLElement | null; row; row = row.previousElementSibling as HTMLElement | null) {
      // One that still grows is drawn to its foot of now alone (rows-go.ts).
      const end = Math.max(row.getBoundingClientRect().bottom - view.top, row.offsetTop + row.offsetHeight - el.scrollTop)
      if (end < over - Math.max(way, 0)) break
      moves.push(row)
    }
    if (!moves.length) return false
    for (const el of this.hung) el.isConnected ? moves.push(el) : this.hung.delete(el)
    // Rows drawn past the list's end would make the list longer: they are cut there, or at the card of a job under them.
    const under = rows.nextElementSibling, room = Math.max(0, Math.floor(!under || under.matches('.status-room') ? view.bottom - rows.getBoundingClientRect().bottom : foot))
    // Coming down they are never past it, and what stands above the place the list has now is seen all the same.
    if (way > 0) {
      rows.style.overflowY = 'clip'
      rows.style.paddingBottom = `${room}px`
      rows.style.marginBottom = `${-room}px`
    }
    // Firefox holds the row one reads by where it is drawn: one that changes on the way took the list along by the way left.
    el.style.overflowAnchor = 'none'
    // An iPhone can draw a frame before the move's own time begins: without the fill every row stood at the end in that one.
    const { duration, easing, began } = on, clock = { duration, easing, began, fill: 'backwards' as const }
    // (A row that springs back from his swipe has that way in its `translate`: 05-messages.css.)
    const runs = moves.map((row) => row.animate(row.matches('[data-reply-return]') ? [{ transform: `translateY(${way}px)` }, { transform: 'translateY(0)' }] : [{ translate: `0 ${way}px` }, { translate: '0 0' }], clock))
    const other = beside?.(way - foot, clock)
    if (other) runs.push(other)
    if (Math.abs(foot) >= 1) for (const part of el.children) if (part !== rows && part.childElementCount) runs.push(part.animate([{ translate: `0 ${foot}px` }, { translate: '0 0' }], clock))
    begin(runs, began)
    const end = () => {
      if (this.rising?.runs !== runs) return
      this.rising = undefined
      for (const run of runs) run.cancel()
      el.style.overflowAnchor = rows.style.overflowY = rows.style.paddingBottom = rows.style.marginBottom = ''
    }
    runs[0]!.onfinish = end
    this.rising = { by: way, foot, runs, clock, end }
    return true
  }
  /** The list is drawn on by `px` from now on (scroller.ts), and so are its rows, for as long as they are on their way: cut further
   *  down than that they made it longer than it is. */
  draws(el: HTMLElement, px: number) {
    const { style } = el.firstElementChild as HTMLElement, room = parseFloat(style.paddingBottom) + px - drawnOn(el)
    drawOn(el, px)
    if (!this.rising || Number.isNaN(room)) return
    style.paddingBottom = `${Math.max(0, room)}px`
    style.marginBottom = `${Math.min(0, -room)}px`
  }
  /** His finger has come down on the foot of the chat, which is on its way: the rows stand with it, and go on as he lifts. */
  stand(down: boolean) {
    if (!this.rising?.waits) this.rising?.runs.forEach((run) => (down ? run.pause() : run.play()))
  }
  /** Something outside the list goes with its rows, now and when more comes. */
  along(el: HTMLElement) {
    if (this.hung.has(el) && el.isConnected) return
    this.hung.add(el)
    const r = this.rising, on = r?.runs.find((run) => run.effect)
    if (!on) return
    const run = el.animate([{ translate: `0 ${r!.by}px` }, { translate: '0 0' }], r!.clock)
    if (r!.waits) {
      run.currentTime = on.currentTime
      run.pause()
    } else if (on.startTime !== null) run.startTime = on.startTime
    // They set out with the next frame: with them, not when it is ready itself.
    else void on.ready.then(() => { if (this.rising === r && !r!.waits) run.startTime = on.startTime }, () => {})
    r!.runs.push(run)
  }
  /** It stands in its place from now on: something is about to measure the rows. */
  risen() {
    this.rising?.end()
  }
  // The way that is left becomes the list's own: what he sees stays where it is. A list too short to scroll that far
  // cannot take it: there the rows wait where they are, and go on as he lifts (lifted).
  private takeOver(el: HTMLElement) {
    const left = this.lowered
    if (this.rising && left > bottom(el)) {
      this.rising.waits = true
      return this.rising.runs.forEach((run) => run.pause())
    }
    this.risen()
    if (left >= 1) this.scroll(el, bottom(el) - left)
  }

  // A scroll event. Away from the end, or on a glide to it, finding the list at the end makes
  // it the list's to keep (the glide's last frames only close the px that are left). At the
  // end, only his own move up gives it to him; any other move is layout, and the end is kept.
  // A glide to a place is nobody's until it ends. Returns the touchmove that began his finger's
  // drag, on the first scroll that drag makes.
  scrolled(el: HTMLElement) {
    if (this.putAgain(el)) return
    // Only a scroll with nothing laid out anew is the drag's: the page changing under a finger
    // that is down (the box fitting itself, the keyboard) scrolls the list without the finger.
    const laid = paneOf(el) !== this.size.pane || contentOf(el) !== this.size.content
    const f = this.finger
    const drag = f && !f.done && !laid && el.scrollTop !== this.at && this.upright() ? f.moved : undefined
    if (drag) f!.done = true
    const told = this.handOn()
    // A press that is over moves nothing itself: what the list does then is his only with nothing laid out anew (his). What
    // the press brought was: WebKit fits the offset to it (a message's words gone before its edit box has come).
    let hand = told && (this.moves || Boolean(this.fling))
    // After Jump to present, with no hand of his on the list: a move from the end is what a fling of before the
    // press still does (on an iPhone its deceleration goes on writing its own offset), never him leaving. The end
    // is put back.
    const taken = !hand && performance.now() < this.taken
    // WebKit on iOS tells nothing of a finger that lands on a list that still glides, nor of the throw it goes on
    // to (seen in the Simulator). A list that moves with nothing laid out and nothing of ours behind it
    // is that glide.
    if (SYSTEM_GLIDE && !told && !taken && !laid && typeof this.state !== 'object' && Math.abs(el.scrollTop - this.at) > 1) {
      if (!this.fling) this.hands++
      this.fling = { quiet: 0 }
      hand = this.coasting = true
    } else if (this.slid && told && !this.held && !this.fling && !laid && typeof this.state !== 'object' && Math.abs(el.scrollTop - this.at) > 1) {
      // The glide began after the finger had gone.
      this.fling = { quiet: 0 }
      hand = true
    }
    if (this.fling) this.coasts()
    if (hand) {
      if (el.scrollTop !== this.at) this.down = el.scrollTop > this.at
      if (this.wheel && el.scrollTop !== this.at) this.wheel = 'moving'
      this.panEnded = false
      this.his = performance.now() + MOMENT
    }
    if (atEdge(el) || (this.pending?.here && this.ranOut(el))) this.pending?.done()
    const his = hand || !laid
    if (taken) this.taken = Math.min(this.takenMost, Math.max(this.taken, performance.now() + MOMENT))
    // A wheel's first pixel and its last reversal are real movements. The usual
    // tolerance for a resting finger would give them back to the next live edit.
    // A later notification for our own history adjustment is still that same
    // place. It cannot turn a wheel stopped just short of the end into an arrival.
    const end = this.atEnd(fromEnd(el), hand)
    if (this.state === 'end') {
      // Under his finger a move toward the end is his too: the list was still short of it (lifted).
      const moved = this.held ? !this.resting(el) : el.scrollTop < this.at
      if (his && !taken && moved && !end) this.release(told ? 'his' : 'moved')
      else if (!his || taken) this.keep(el)
    } else if ((this.state === 'free' || this.state.glide === 'end') && end && !(this.leaving && el.scrollTop <= this.at)) this.state = 'end'
    if (!end || this.state === 'end') this.leaving = false
    this.at = el.scrollTop
    this.look(el)
    if (this.state === 'free') this.takeRoom()
    return drag
  }

  // How many times the list has been sent somewhere: a place worked out before the last one is no longer his.
  runs = 0

  // Puts the list at a place at once. The end is kept if that is where it leaves him.
  place(el: HTMLElement, top: number) {
    this.takeRoom(true)
    this.runs++
    this.release('jump')
    this.scroll(el, top)
    this.settle(el)
  }

  // He is meant to be where this can be seen: from here on that is his place, or the end if it is there.
  bring(el: HTMLElement, target: Element, glides = false) {
    this.room?.()
    const box = target.getBoundingClientRect(), view = el.getBoundingClientRect(), low = this.lowered + (this.toEnd && (glides || this.state !== 'end') ? Math.max(0, fromEnd(el)) : 0)
    const over = box.top - low - view.top - (this.lift?.px ?? 0), under = view.bottom - box.bottom + low
    // What came at the end glides in, or the list glides there: that brings it along. What is to be seen at once (a card that
    // grew under a press, with its field) waits for no glide that has not begun: the list may stay where it is.
    if (low && over >= 0 && under >= 0) return
    this.takeRoom(true)
    if (glides && !reducedMotion()) {
      const by = over < 0 ? over : under < 0 ? Math.min(-under, over) : 0
      return by ? this.glide(el, Math.max(0, Math.min(el.scrollTop + by, bottom(el))), true) : undefined
    }
    this.takeOver(el)
    this.stop(el)
    const was = el.scrollTop
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    if (el.scrollTop === was) return
    this.runs++
    this.settle(el)
  }

  // Discord's glide, to the end as it is on each frame or to a fixed place. It ends at the end
  // or free by where it was going, not by a later scroll event. `tap`: he pressed for it on the
  // screen, which on a touch screen has a pace of its own.
  glide(el: HTMLElement, to: 'end' | number | (() => number), tap = false, arrived?: () => void) {
    const end = to === 'end'
    if (!end) {
      this.room?.()
      this.takeRoom(true)
    }
    this.runs++
    this.takeOver(el)
    this.still(el, true)
    this.leaving = false
    if (end && isEnd(el)) this.settle(el, 'end')
    else this.state = { glide: end ? 'end' : 'place' }
    if (!end) this.lost = 'jump'
    glide(el, end ? () => bottom(el) : to, this.motion, () => { this.settle(el, end ? 'end' : undefined); arrived?.() }, (top) => this.scroll(el, top), tap && touch() ? TAP_GLIDE : undefined)
  }

  glideBy(el: HTMLElement, by: number) {
    this.takeRoom(true)
    this.glide(el, Math.max(0, Math.min(el.scrollTop + by, bottom(el))))
  }

  // Jump to present arrives: he sees the last of the way to the newest message. `cut`: the list is
  // about to become its newest messages, and is placed in the render that draws them (keep), before
  // it is shown.
  arrive(el: HTMLElement, cut: boolean) {
    if (cut) this.state = { glide: 'end', waits: true }
    else if (fromEnd(el) > NEAR * el.clientHeight) this.lastOfTheWay(el)
    else this.glide(el, 'end', true)
  }
  private lastOfTheWay(el: HTMLElement) {
    this.scroll(el, bottom(el) - (touch() ? LAST : NEAR * el.clientHeight))
    this.glide(el, 'end', true)
  }

  // A jump to a message (one answered, a search result, a pin, the first new one), or with no row to
  // the list's top, arrives in the same way, from the side he is on. The message comes to rest in the
  // middle of the list; on a touch screen at its top, and so does one too tall for the list, clear of a
  // bar that hangs there (`under`). One the end will not let move leaves him at the newest message.
  // `from`: the stretch it is in has just landed between him and it, so what is in view says nothing. `here`: the chat
  // opens at it, and he has seen nothing else of it: it stands there.
  show(el: HTMLElement, row?: Element, under = 0, arrived?: () => void, from?: 'above' | 'below' | 'here') {
    this.room?.()
    this.takeRoom(true)
    this.takeOver(el)
    let last = 0
    const rest = () => (row?.isConnected ? last = this.restOf(el, row, under) : last)
    if (isEnd(el) && bottom(el) - rest() <= 3) {
      this.settle(el, 'end')
      return arrived?.()
    }
    const way = from === 'above' ? -Infinity : from === 'below' ? Infinity : el.scrollTop - rest(), pane = el.clientHeight
    if (from === 'here') this.scroll(el, rest())
    else if (Math.abs(way) > NEAR * pane) this.scroll(el, rest() + Math.sign(way) * pane * (touch() ? 0.5 : NEAR))
    this.glide(el, rest, true, arrived)
  }

  /** Where the list stands with this row shown. */
  restOf(el: HTMLElement, row: Element, under: number) {
    const r = row.getBoundingClientRect(), y = el.scrollTop + r.top - el.getBoundingClientRect().top
    const middle = y - (el.clientHeight - r.height) / 2
    return Math.min(bottom(el), Math.max(0, touch() ? y - under : Math.min(y - under, middle)))
  }

  // Where a glide under way is heading, else where the list is: the next paging step starts there.
  heading(el: HTMLElement) {
    return this.motion.frame ? this.motion.to : el.scrollTop
  }

  // Jump to present takes over the previous fling, but never a held finger
  // or a new gesture. Otherwise keep() can drop a jump that trims old pages.
  // For a moment after a press that ended his fling no move without his hand is his (TAKEN): what
  // was left of the fling, or a late word of where it had been, is not him leaving the end. With no
  // fling to end there is nothing left over: a scroll by assistive technology (VoiceOver's three
  // fingers, Switch Control) or find in page right after the press is his, as at any other time.
  toPresent(el: HTMLElement) {
    this.room?.()
    // Or it has moved and the page has not been told yet.
    const flung = Boolean(this.fling) || (SYSTEM_GLIDE && Math.abs(el.scrollTop - this.at) > 1)
    this.pending?.done()
    this.wheel = false
    this.still(el, true)
    this.stop(el)
    this.coasting = false
    this.his = 0
    this.taken = flung ? performance.now() + TAKEN : 0
    this.takenMost = flung ? performance.now() + TAKEN_MOST : 0
  }

  // The list is about to be put somewhere by the app (Jump to present, a jump to a message, a
  // glide, a place settled): a fling of his still running ends here. On an iPhone a tap that is not
  // on the list does not end it, and its deceleration goes on writing its own offset over whatever
  // the page writes: the place was drawn for one frame and the old offset came back, which in a
  // list just cut to its newest messages is some other place, or past its end with nothing drawn
  // (the arrow did something different each time). The list's own scrolling is
  // switched off for two frames, which ends a deceleration; the page's own writes still land.
  // Only after a finger's drag: a computer's list is never switched off (its bar would blink). `sent`: the list is
  // sent somewhere by a press or a jump: an iPhone or iPad does not say of every fling, so there it is done each time,
  // unless his finger is on the list.
  private still(el: HTMLElement, sent = false) {
    if (!this.fling && !(sent && SYSTEM_GLIDE && !this.held)) return
    window.clearTimeout(this.fling?.quiet)
    this.fling = undefined
    this.coasting = false
    this.his = 0
    if (this.stilled) return
    const was = el.style.overflowY
    el.style.overflowY = 'hidden'
    this.stilled = requestAnimationFrame(() => {
      this.stilled = requestAnimationFrame(() => {
        this.stilled = 0
        el.style.overflowY = was
      })
    })
  }

  // Input stops a glide, and the view is by where that left it. Under a hand on the list one to the end
  // only waits: what the hand does decides (scrolled, lifted).
  stop(el: HTMLElement | null) {
    if (this.toEnd) this.lost = 'his'
    cancelAnimationFrame(this.motion.frame)
    this.motion.frame = 0
    if (el && typeof this.state === 'object') this.settle(el, this.held && this.toEnd ? 'end' : undefined)
  }
}
