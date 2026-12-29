// One finger, one gesture. A touch can turn into a move (a scroll, a swipe between pages, a
// sheet drawn up or down, a pinch), a long press, or a selection of text, and each of those was
// decided by its own code: a finger held a little too long on its way into a swipe was all three
// at once, and the touch that opened a sheet went on scrolling and swiping the page under it.
// Here the first to take the touch has it until every finger is up:
//   a move ends a waiting long press (wait) and lets no selection start;
//   a finger that stops something on its way (grasp) has that from then on, also while it lies still;
//   a long press (take) or a layer that opens under a still finger (seize) ends the touch for
//   everything else: no handler hears another move of it, and the page does not scroll;
//   a selection, where text can be selected, keeps the finger for itself.
// Nothing that swipes or drags asks: it stops hearing moves. A long press is longPress() here, the
// one wait for a hold in the app: whatever shows something for a finger that rests (a message's
// sheet, a picture's, a server's, the ways to send, a photo held up) waits through it, so each
// ends for the same reasons and none fires in the middle of a pinch. usePress (Sheet.tsx) is its
// usual caller, and also marks what it is on (data-press) so that text there is not selectable
// on a touch screen (12-status-dots.css): where a long press means something, it is not a selection.

import { fingerSpeed } from './finger-speed.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { listen } from './perf.ts'
import { GIVE } from './scroller.ts'

export type Gesture = 'move' | 'press' | 'layer' | 'select'

/** How far a finger may wander and still be a press. */
export const SLOP = 10
/** How long a finger rests before it is a long press. */
export const HOLD_MS = 500

let down: { x: number; y: number; t: number } | null = null
let won: Gesture | null = null
let grasped = false
const waiting = new Set<() => void>()
let slideFrom: Element | undefined
let unblockMove: (() => void) | undefined

function win(kind: Gesture) {
  won = kind
  // Do not make every touch a blocking one. Chromium holds socket callbacks for
  // about 100 ms on down if a non-passive move listener is already on its path.
  if (kind === 'press' || kind === 'layer') {
    unblockMove ??= listen(window, 'touchmove', blockMove, { capture: true, passive: false })
  }
  // A touch that is a move (a scroll of a list, a drawer drawn, a swipe) presses nothing: the
  // stylesheets light a row under the finger only while this is not on the page (27-states.css).
  // Lit, a row stayed pressed through the whole scroll or drag it began
  // (X109 and X069).
  if (kind === 'move') document.documentElement.dataset['moving'] = ''
  for (const lost of [...waiting]) lost()
}

/** Who has the touch now (null: nobody yet, or no finger is down). */
export const gesture = () => won

/** A long press has waited its time: true when the touch is its own from here. With no finger
 *  down (a mouse, a pen, a key) there is nothing to settle. */
function take(): boolean {
  if (!down) return true
  if (won) return false
  win('press')
  return true
}

/** A layer opened under a finger that is down and has not moved (a hold of its own kind), or a
 *  finger came down where a layer refuses it: what is left of that touch is nobody's. A long
 *  press that opened the layer has the touch already, and a move in progress ends as a move. */
export function seize() {
  if (down && !won) win('layer')
}

/** The finger that has just come down draws a selection's end: no hold, no swipe and no scroll of ours has it. */
export function selects() {
  if (down && !won) win('select')
}

/** A finger came down on something on its way and stopped it there, `off` px from its place: a sheet, a drawer or a panel
 *  going back or on to another height. The touch is its move's from now on. It was nobody's while the finger lay still, so
 *  half a second later the hold of the row under it opened that row's menu, and what he held followed him no more. Less than
 *  the slop off, it is at rest to him, and a hold there is the row's. */
export function grasp(off: number) {
  if (!down || won || !(Math.abs(off) > SLOP)) return
  win('move')
  grasped = true
}

/** A long press, for every surface: `fire` runs once a finger has rested for the hold's time and
 *  the touch has become nothing else. The wait ends, unfired, the moment the touch is another
 *  gesture's: the finger moved past the slop, a second finger landed (anywhere on the screen, and
 *  also together with the first), text was selected, a layer opened under it. A finger that comes
 *  down while a pinch or a pan still has a finger on the screen waits in vain: that touch is the
 *  move's until every finger is up. Returns what calls the wait off (the finger lifted).
 *  `when`: a reason of the surface's own not to fire, asked before the touch is taken.
 *  `lost`: told when the wait ended because the touch went to another gesture.
 *  `slideFrom`: a touch-action:none control whose hold is itself a slide. It handles the
 *  first moves too, but a second finger, selection or layer still ends its wait. */
export function longPress(fire: () => void, options: { ms?: number; when?: () => boolean; lost?: () => void; slideFrom?: Element } = {}): () => void {
  let timer: number | undefined
  if (options.slideFrom) slideFrom = options.slideFrom
  const off = () => {
    window.clearTimeout(timer)
    if (slideFrom === options.slideFrom) slideFrom = undefined
    waiting.delete(taken)
  }
  const taken = () => {
    off()
    options.lost?.()
  }
  waiting.add(taken)
  timer = window.setTimeout(() => {
    off()
    if (options.when && !options.when()) return
    if (take()) fire()
    else options.lost?.()
  }, options.ms ?? HOLD_MS)
  return off
}

// A layer on its way out (a sheet sliding down, the + drawer going, a dialog fading) stops taking
// input at once, and so a finger that came down on what is still drawn of it landed on
// what is behind it, which the finger could not see: a tap meant for the drawer pressed the chat,
// and a double tap there reacted to a message
// (item 110). What is drawn of such a layer still holds that touch, and does nothing with it: no press,
// no click, no scroll and no long press behind it. Where it no longer is, the touch is the page's.
// The same for a press of the mouse.
const going = new Set<Element>()
let unguard: (() => void) | undefined
function guard(e: TouchEvent) {
  const t = e.changedTouches[0]
  if (!t || !onGoing(t)) return
  seize()
  if (e.cancelable) e.preventDefault()
  e.stopImmediatePropagation()
}
function blockMove(e: TouchEvent) {
  if (e.cancelable) e.preventDefault()
  e.stopImmediatePropagation()
}

/** `parts` are on their way out: a touch that comes down where one of them is drawn now is
 *  nobody's. Returns what ends that (they are gone). */
export function holdTaps(...parts: Element[]): () => void {
  for (const el of parts) going.add(el)
  unguard ??= listen(window, 'touchstart', guard, { capture: true, passive: false })
  return () => {
    for (const el of parts) going.delete(el)
    if (!going.size) { unguard?.(); unguard = undefined }
  }
}

/** `el` is still drawn and no longer his: under another, or on its way out. No press or key runs anything in it and
 *  it is not read out (html [data-away]). Returns the way back. (Not the inert attribute: WebKit lays out and
 *  paints everything in it again as it changes, in the very frame a move should begin.) */
export function away(el: HTMLElement): () => void {
  el.dataset['away'] = ''
  el.setAttribute('aria-hidden', 'true')
  const active = document.activeElement
  if (active instanceof HTMLElement && el.contains(active)) active.blur()
  return () => {
    delete el.dataset['away']
    el.removeAttribute('aria-hidden')
  }
}
/** `el` is on its way out: away, and what is still drawn of it (`parts`, else all of it) holds a finger. */
export function goes(el: HTMLElement, ...parts: Element[]): () => void {
  const back = away(el), free = holdTaps(...(parts.length ? parts : [el]))
  return () => { free(); back() }
}

/** The clear shield over a page that goes (nav-slide.ts) has the finger, and it is not to be taken from it: what he presses
 *  there is only put off. */
export const onShield = (at: EventTarget | null) => at instanceof Element && at.matches('.going-shield')
const onGoing = (at: { clientX: number; clientY: number; target: EventTarget | null }) => {
  if (onShield(at.target)) return false
  for (const el of going) {
    if (!el.isConnected) { going.delete(el); continue }
    const r = el.getBoundingClientRect()
    if (at.clientX < r.left || at.clientX >= r.right || at.clientY < r.top || at.clientY >= r.bottom) continue
    // A replacement sheet sits above its leaving sibling. Only its actual
    // controls are live here; the backdrop and the page remain protected.
    const next = at.target instanceof Element && at.target.closest('.sheet-layer:not([data-leaving]) > .sheet')?.parentElement
    const old = el.parentElement
    if (next && old?.matches('.sheet-layer[data-leaving]') && next.parentElement === old.parentElement &&
        (old.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    return true
  }
  return false
}

function clearTouch() {
  unblockMove?.()
  unblockMove = undefined
  down = null
  won = null
  grasped = false
  delete document.documentElement.dataset['moving']
}
function lift(e: TouchEvent) {
  if (e.touches.length) return
  // Let go of as soon as a tap, what he had stopped is tapped; after a hold's time the lift presses nothing.
  if (grasped && e.timeStamp - down!.t >= HOLD_MS) swallowRelease()
  clearTouch()
}

/** The finger's lift from here on presses nothing: what a hold opened, or a drag brought, may now be
 *  under it, and the tap the browser makes of the lift would land there (Delete, say). Swallowed is
 *  everything up to its click, or until shortly after the lift when no click comes. */
export function swallowRelease() {
  const kinds = ['click', 'mousedown', 'mouseup'] as const
  const listeners = new AbortController()
  const options = { capture: true, signal: listeners.signal }
  let timer: number
  const stop = () => {
    window.clearTimeout(timer)
    listeners.abort()
  }
  const swallow = (e: MouseEvent) => {
    if (e.type === 'click' && e.detail === 0) return // keyboard or assistive activation
    e.preventDefault()
    e.stopPropagation()
    if (e.type === 'click') stop()
  }
  for (const k of kinds) window.addEventListener(k, swallow, options)
  // A compatibility click has no new pointerdown. If the old gesture
  // produced no click, its guard must not consume the next deliberate tap.
  window.addEventListener('pointerdown', e => { if (e.isPrimary) stop() }, options)
  const lifted = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(stop, 400)
  }
  window.addEventListener('pointerup', lifted, { ...options, once: true })
  window.addEventListener('pointercancel', lifted, { ...options, once: true })
  timer = window.setTimeout(stop, 5000)
}

// --- a drag, to its end

type End = (at: { timeStamp: number }) => void
type Followed = { /** Something goes with the finger by now. */ goes: () => boolean; /** The card it draws, or would. */ card?: HTMLElement | undefined }
// Every finger that is followed now, by how that ends.
const followed = new Map<End, Followed>()
const endEach = (at: { timeStamp: number }, which: (f: Followed) => boolean = () => true) => {
  const all = [...followed].filter(([, f]) => which(f))
  for (const [end] of all) end(at)
  return all.length > 0
}
/** Whatever else ends a touch ends every drag in progress, as a lift would: each finishes or goes
 *  back by where it is and how fast it was going, at once, never left where the finger was. */
const interrupt = (at: { timeStamp: number }) => void endEach(at)
/** Escape breaks off what is being dragged, and nothing else: false where nothing is. A finger that lies still or scrolls drags
 *  nothing, whoever waits for its lift: what is open closes at the first press. */
export const breaksOff = (at: { timeStamp: number }) => endEach(at, (f) => f.goes())
/** `el` goes by itself, also from under a finger: that draws no card in it any more, which sets off from where he had it (goesFromHere). */
export const letGoOf = (el: HTMLElement) => void endEach({ timeStamp: performance.now() }, ({ card }) => Boolean(card && el.contains(card)))

/** A drag a finger is making (a sheet drawn down by pointer events, say): `end` is called once,
 *  by itself, when something other than the finger's own lift ends the touch: the touch or the
 *  pointer cancelled, a second finger, the page hidden, the app back from the background. Returns
 *  what the drag calls when it ends its own way (its lift), after which it is not called.
 *  `goes`: where nothing goes with the finger from the start. */
export function dragging(end: End, { goes = () => true, card }: Partial<Followed> = {}): () => void {
  const once: End = (at) => {
    followed.delete(once)
    end(at)
  }
  followed.set(once, { goes, card })
  return () => void followed.delete(once)
}

/** The rest of the touch `e` began, for a drag that follows it (a swipe between screens, a drawer
 *  drawn, a picture thrown): its moves to `move` and its end to `end`, once, whatever ends it
 *  (dragging). Heard on the node the touch began on, where its events go to the end of the touch
 *  even once a render has taken that node out of the page: there the document and every box that
 *  held it hear nothing more of it, and a drag heard there stood where the finger had left it, a
 *  fifth of the way across, until another touch (on an iPhone, a message row drawn again as a banner
 *  came in, item 128). Returns what lets the touch go with no end (it was another gesture's). `goes`, as for
 *  dragging: without it nothing does, and only the lift is waited for. */
export function followTouch(e: TouchEvent, { move, end, goes = () => false, card }: { move?: (e: TouchEvent) => void; end: End } & Partial<Followed>): () => void {
  const target = e.target instanceof Node ? e.target : document
  const unhear = () => {
    offMove?.()
    offEnd()
    offCancel()
  }
  const ended = (u: TouchEvent) => {
    // An end the window did not hear (its node gone from the page) is the arbiter's too.
    if (!target.isConnected) lift(u)
    if (u.type !== 'touchcancel' && u.touches.length) return
    unhear()
    letGo()
    end(u)
  }
  // A list tracking only the lift must leave its native pan non-blocking.
  const offMove = move && listen(target, 'touchmove', move, { passive: false })
  const offEnd = listen(target, 'touchend', ended, !move)
  const offCancel = listen(target, 'touchcancel', ended, !move)
  const letGo = dragging((at) => {
    unhear()
    end(at)
  }, { goes, card })
  return () => {
    unhear()
    letGo()
  }
}

type Swipe = {
  /** Where it goes: 1 to the right, -1 to the left. */
  way: 1 | -1
  /** It is this swipe: what it moves is taken. How far along that already stands, px (a push caught on
   *  its way in), or false to let the touch go. */
  take: () => number | false
  /** How far along it must come for a let-go to go through, px. */
  past: number
  /** A throw goes through before that point. */
  flick?: boolean
  /** Each move: how far along, px, and whether a let-go would go through there. */
  move: (along: number, past: boolean) => void
  /** Its end: how fast it was going its way (px per ms), whether it goes through by that and by where
   *  it is, and whether the finger lifted or something else ended the touch. */
  end: (along: number, velocity: number, goes: boolean, lifted: boolean) => void
}

/** Whether something from `el` up to `stop` scrolls sideways under a finger going `way`, and so has the swipe. By what
 *  it can do, not by what it is: code that wraps scrolls nowhere, and wide code or a table at its end has nowhere to
 *  go on to. There the swipe is the page's, as it goes on from one scroller to the next on iOS. */
export function scrollsAcross(el: Element | null, way: 1 | -1, stop: Element | null = null) {
  for (; el && el !== stop && el !== document.body; el = el.parentElement) {
    const room = el.scrollWidth - el.clientWidth
    if (room > 1 && (way > 0 ? el.scrollLeft > 1 : el.scrollLeft < room - 1) && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
  }
  return false
}

/** How much more across than up or down a move is before it is a swipe. */
const ACROSS = 1.5

/** A swipe across the screen, by the touch `e` began: Back, the list's own swipe, a panel's, a
 *  settings section's and a message's reply are all this one, so each is told from a scroll the same
 *  way, taps in the hand at the point where letting go would go through (either way across it), and
 *  asks completesSwipe whether it does: thrown back, it goes back, however far it had come. Returns
 *  what ends it from outside: `true` settles it from where it is, `false` lets it go with no end, for
 *  a page that puts things back itself. */
export function followSwipe(e: TouchEvent, { way, take, past, flick = true, move, end }: Swipe): (settle: boolean) => void {
  const first = e.touches[0]!, speed = fingerSpeed()
  let from = 0, along = 0, on = false, over = false, done = false
  speed.start(first.clientX * way, e.timeStamp)
  const drop = () => {
    done = true
    free()
  }
  const ended = (at: { timeStamp: number }) => {
    if (done) return
    done = true
    if (!on) return
    const velocity = speed.at(at.timeStamp)
    end(along, velocity, completesSwipe(false, velocity, along > past, flick), 'type' in at && at.type === 'touchend')
  }
  const free = followTouch(e, {
    move(m) {
      const t = m.touches[0]
      if (!t || done) return
      const x = (t.clientX - first.clientX) * way, y = Math.abs(t.clientY - first.clientY)
      speed.add(t.clientX * way, m.timeStamp)
      if (!on) {
        if (Math.hypot(x, y) <= SLOP) return
        // Up or down it is a scroll, and the other way across it is not this one.
        if (y > Math.abs(x)) return drop()
        if (Math.abs(x) < ACROSS * y) return
        const at = x > 0 && take()
        if (at === false) return drop()
        on = true
        from = at
        swallowRelease()
        // The tap comes mid-flight: the engine is woken now that this is a swipe, not at every finger down.
        prepareHaptic('light')
      }
      if (m.cancelable) m.preventDefault()
      along = Math.max(0, x + from)
      const now = along > past
      if (now !== over) {
        over = now
        haptic('light')
      }
      move(along, over)
    },
    end: ended,
    goes: () => on,
  })
  return (settle) => {
    if (done) return
    if (settle) ended({ timeStamp: performance.now() })
    drop()
  }
}

// Capture reaches the enclosing panel first. Offer the start once, inside out, so only
// the first willing drawer follows it. Removing that drawer cannot pass the drag on.
const drawerStarts = new WeakMap<EventTarget, (e: TouchEvent) => boolean>()
const offered = new WeakSet<TouchEvent>()
function startDrawer(e: TouchEvent) {
  if (offered.has(e) || e.touches.length !== 1 || !(e.target instanceof Element)) return
  if (e.target.closest('input, textarea, select, [contenteditable=true], [role=slider], [data-drag-handle], .offline-pill')) return
  offered.add(e)
  for (const node of e.composedPath()) if (drawerStarts.get(node)?.(e)) break
}

// A cancelled touch never navigates. Momentum only belongs to a finger
// lifted while it is still moving, not one paused partway through a drag.
export function completesSwipe(cancelled: boolean, velocity: number, past: boolean, canFlick = true) {
  return !cancelled && velocity > -0.5 && (past || (canFlick && velocity > 0.5))
}

// A sheet can contain a scrolling list and tappable, horizontally swipeable rows. Observe
// from capture, before a row stops propagation. A browser can cancel the pointer as soon
// as the list starts scrolling, so follow the original touch all the way to its lift.
export function drawerPull(host: HTMLElement, begin: (target: Element) => {
  rise?: number
  /** While it goes back to rest or on to another of its heights, never as it comes in or goes for good: stops it where he sees
   *  it, and says how far off its place that is, px (above it: less than 0). */
  stops?: () => number
  /** A resize handle starts measuring at the first deliberate move. */
  resizeHandle?: boolean
  move: (dy: number, event: TouchEvent, first: boolean) => void
  /** `last`, for a drag that took the drawer: the speed at the last move (`velocity` is it only
   *  when the lift came soon enough after), the ms from that move to the end of the touch, and the
   *  moves of the finger that were seen. For the record only (perf.ts released). */
  end: (dy: number, velocity: number, cancelled: boolean, last?: { v: number; gap: number; moves: number }) => void
} | null) {
  let stop: (() => void) | undefined
  drawerStarts.set(host, e => {
    const first = e.touches[0], target = e.target
    if (!first || !(target instanceof Element) || stop) return false
    const pull = begin(target)
    if (!pull) return false
    const lists: { el: HTMLElement; overflow: string; range: number }[] = []
    let offset = 0, range = 0
    if (!target.closest('.grab, .sheet-head, .panel-head')) {
      for (let el: Element | null = target; el; el = el.parentElement) {
        const room = el.scrollHeight - el.clientHeight
        if (el instanceof HTMLElement && room > 0 && /auto|scroll/.test(getComputedStyle(el).overflowY)) {
          lists.push({ el, overflow: el.style.overflowY, range: room })
          offset += Math.max(0, el.scrollTop)
          range += room
        }
        if (el === host) break
      }
    }
    // Caught on contact: left to go on, what moves it would mask the finger's own moves until it is over.
    const caught = offset ? 0 : pull.stops?.() ?? 0
    if (caught) {
      grasp(caught)
      pull.move(caught, e, false)
    }
    let y = first.clientY, t = e.timeStamp, dy = caught, travel = 0, vertical = false, owned = false, moves = 0
    // How fast it draws the drawer: a stroke spent on a list in it is no throw.
    const speed = fingerSpeed()
    speed.start(0, t)
    const rise = Math.max(-caught, lists.some(({ el, range }) => el !== host && range > GIVE) ? 0 : pull.rise ?? 0)
    // A resized viewport invalidates the captured edge and list ranges. The
    // original node may still receive a late lift after its replacement.
    const width = window.innerWidth, height = window.innerHeight
    const resized = () => window.innerWidth !== width || window.innerHeight !== height
    const onResize = () => { if (resized()) stop?.() }
    window.addEventListener('resize', onResize)
    const finish = (cancelled: boolean, velocity: number, gap = 0) => {
      window.removeEventListener('resize', onResize)
      stop = undefined
      if (!owned) {
        // A tap or a horizontal gesture lets the spring resume without a dismissal.
        if (caught) pull.end(caught, 0, true)
        return
      }
      for (const { el, overflow } of lists) el.style.overflowY = overflow
      pull.end(dy, velocity, cancelled, { v: speed.at(t), gap, moves })
    }
    const free = followTouch(e, {
      move(m) {
        if (resized()) return stop?.()
        const point = m.touches[0]
        if (!point) return
        moves++
        if (!vertical) {
          const x = point.clientX - first.clientX, distance = point.clientY - first.clientY
          if (Math.hypot(x, distance) <= SLOP) return
          if (Math.abs(x) >= Math.abs(distance)) return stop?.()
          vertical = true
        }
        // Native scrolling and momentum until the top. Count displacement from the starting
        // offset, since scrollTop may already include the current event on the compositor.
        const step = point.clientY - y
        y = point.clientY
        t = m.timeStamp
        const anchor = pull.resizeHandle && !owned && !caught
        const next = dy + (anchor ? 0 : step) - offset
        if (!anchor && !owned && !caught && next <= 0 && (!rise || offset > 0)) {
          offset = Math.min(range, -next)
          return
        }
        if (m.cancelable) m.preventDefault()
        const taking = !owned
        if (taking) {
          owned = true
          swallowRelease()
          for (const list of lists) list.el.style.overflowY = 'hidden'
        }
        // Once a native pan has latched, preventDefault alone cannot stop a second scroll
        // on reversal. Only the travel left after returning the sheet goes into the list.
        const previous = offset
        offset = Math.min(range, Math.max(0, -rise - next))
        if (taking || offset !== previous) {
          let rest = offset
          for (const { el, range } of lists) {
            el.scrollTop = Math.min(range, rest)
            rest -= Math.min(range, rest)
          }
        }
        const prior = dy
        dy = Math.max(-rise, next)
        travel += anchor ? step : dy - prior
        speed.add(travel, t)
        pull.move(dy, m, taking)
      },
      end(at) {
        finish(resized() || !('type' in at && at.type === 'touchend'), speed.at(at.timeStamp), at.timeStamp - t)
      },
      goes: () => owned || caught !== 0,
      card: host,
    })
    stop = () => { free(); finish(true, 0) }
    return true
  })
  const off = listen(host, 'touchstart', startDrawer, { capture: true, passive: true })
  return () => { off(); drawerStarts.delete(host); stop?.() }
}

// A selection inside a field or what is being edited is the field's own, not the page's.
function ofField(selection: Selection) {
  const active = document.activeElement
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.selectionStart !== active.selectionEnd) return true
  const node = selection.anchorNode
  return Boolean((node instanceof Element ? node : node?.parentElement)?.closest('[contenteditable="true"]'))
}

if (typeof window !== 'undefined') {
  // On capture at the window: before every handler of the app's, React's included.
  listen(window, 'touchstart', (e) => {
    // A second finger ends a drag under way: it settles, as at a lift. (Not the touch's own first
    // finger: its pointerdown, which comes first, may have begun a drag already.)
    if (e.touches.length > 1) interrupt(e)
    const t = e.touches[0]!
    if (e.touches.length === 1) {
      if (down) clearTouch()
      down = { x: t.clientX, y: t.clientY, t: e.timeStamp }
      won = null
      delete document.documentElement.dataset['moving']
      return
    }
    // More than one finger is a pinch, never a press. Fingers that land together come as one
    // touchstart (WebKit): no first finger was seen alone, and with nobody known to be down a
    // long press under one of them took the touch in the middle of the pinch.
    down ??= { x: t.clientX, y: t.clientY, t: e.timeStamp }
    if (!won) win('move')
  }, { capture: true, passive: true })
  window.addEventListener('pointerdown', (e) => {
    if (!going.size || !onGoing(e)) return
    // A finger's click is held with its touch (guard); the mouse's comes on its own: the second press of a
    // double click on what closes a layer went to what is behind it.
    if (e.pointerType === 'mouse') {
      if (e.button !== 0) return
      swallowRelease()
    }
    e.preventDefault()
    e.stopImmediatePropagation()
  }, true)
  listen(window, 'touchmove', (e) => {
    if (!down) return
    if (won === 'press' || won === 'layer') return // blockMove owns it
    if (won === 'select') return e.stopImmediatePropagation()
    if (slideFrom?.contains(e.target as Node)) return
    const t = e.touches[0]
    if (!won && t && Math.hypot(t.clientX - down.x, t.clientY - down.y) > SLOP) win('move')
  }, { capture: true, passive: true })
  listen(window, 'touchend', lift, { capture: true, passive: true })
  listen(window, 'touchcancel', (e) => {
    lift(e)
    interrupt(e)
  }, { capture: true, passive: true })
  // The app sent to the background (or brought back from it, the system having kept the touch's
  // end to itself): no finger is on the page any more.
  const away = () => {
    // The OS may keep the lift and cancellation. Retire the pending holds
    // before clearing down, or their timers can win as a new pen press.
    for (const lost of [...waiting]) lost()
    interrupt({ timeStamp: performance.now() })
    clearTouch()
  }
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && away())
  window.addEventListener('pagehide', away)
  window.addEventListener('vocorum:resumed', away)
  // A touch screen's own long press (Android's contextmenu), for every handler in the app, a
  // usePress and a row's own onContextMenu alike: once the touch is a move's or a layer's it is
  // nobody's, and the browser's menu is refused with it. A selection keeps the browser's.
  window.addEventListener('contextmenu', (e) => {
    if (!down || !won || won === 'press') return
    if (won !== 'select') e.preventDefault()
    e.stopImmediatePropagation()
  }, true)
  document.addEventListener('selectstart', (e) => {
    if (down && won && won !== 'select') e.preventDefault()
  }, true)
  document.addEventListener('selectionchange', () => {
    if (!down) return
    const selection = getSelection()
    if (!selection || selection.type !== 'Range' || ofField(selection)) return
    if (!won) win('select')
    else if (won !== 'select') selection.removeAllRanges()
  })
}
