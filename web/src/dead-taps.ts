// A press counts for what the finger went down on. A browser presses a control only if that same control is still under
// the finger as it comes up: one that a new message, a sheet or a list pushed on in those 80 ms gets nothing (WebKit on iOS
// sends no click at all, a computer sends it to whatever holds both places), and nothing tells the page. It is settled here
// once, for every control there is: where the click did not come, or went past it, the control he pressed is pressed.
//
// A control that acts as the finger comes down, and then moves, gets this press on top: let it act on one of the two.
//
// Not pressed after all: what is gone, disabled or on its way out, what something else has come to lie over, a field (only
// the system can give it a keyboard), a touch the app itself refused, and a tap that stopped a gliding list, which presses
// nothing in it on iOS. What lies over the list and does not glide with it is pressed, and so is what stands in a list that
// has come to its end: it only springs back some px there, and iOS sends no click for that either.
//
// A tap on no control at all can still be meant for one. Up to 32px from the middle of a round button that floats over a list
// (`data-floats`: over which) it is that button's, wherever the list has no control of its own there. Such a button is not made
// larger for it, as a row is (52-accessibility.css): a swipe or a long press that begins beside it stays the list's. And what is
// empty round the message box's field is the field's (message-box.ts), which says so here (`takesTaps`).
//
// Each such tap is told to who listens (telemetry.ts): which control, why, and whether it was pressed here, and a tap beside
// a control that he then hit. Nothing is measured while a finger is down, nor for a tap on a control whose click came.
import { FIELD } from './own-press.ts'
import { listen } from './perf.ts'
import { roomIn } from './scroller.ts'

// Read off each element on the way up: a selector of all this costs a tenth of a millisecond at every touch.
const TAGS = new Set(['BUTTON', 'A', 'SUMMARY', 'LABEL', 'INPUT', 'TEXTAREA', 'SELECT'])
const ROLES = new Set(['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'switch', 'checkbox', 'radio', 'textbox', 'combobox'])
const controlOf = (from: Element | null) => {
  for (let el = from; el; el = el.parentElement) if (TAGS.has(el.tagName) || ROLES.has(el.getAttribute('role')!)) return el
  return null
}
// As the app's own gestures know a tap (telemetry.ts).
const SLOP = 10, HOLD_MS = 500
// A click comes within a frame or two of the finger's lift, on a busy phone in 80 ms. One that comes later still belongs to
// it, until CLICK_LATE_MS, and presses nothing again.
const CLICK_MS = 100, CLICK_LATE_MS = 700
// In a list that springs back at its end none comes at all: two frames are enough to know it.
const SPRUNG_MS = 34
// A list that scrolled this short before the finger came down was gliding.
const GLIDE_MS = 120
// The spring at a list's end goes on longer than that, with no scroll told for its last px.
const SPRING_MS = 400
const BESIDE_MS = 1500, BESIDE_PX = 44
const FLOAT_PX = 32

/** `glide`: it stopped a gliding list; `lost`: the control stood there all the time; `moved`, `covered`; `gone`, `anew`: off the
 *  page, `anew` with its like in its place; `off`: disabled; `leaving`; `beside`: the tap before this one fell just beside it. */
export type DeadWhy = 'glide' | 'lost' | 'moved' | 'covered' | 'gone' | 'anew' | 'off' | 'leaving' | 'beside'
/** `at`: the page's clock as the finger came down. `c`: 1 if it was pressed here after all; for `beside` how many px off. */
export type DeadTap = { k: 'dead-tap'; at: number; el: Element; s: DeadWhy; ms: number; c: number }
const listeners = new Set<(r: DeadTap) => void>()
export function onDeadTap(fn: (r: DeadTap) => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
const tell = (r: Omit<DeadTap, 'k'>) => { for (const fn of listeners) fn({ k: 'dead-tap', ...r }) }
/** `takes`: whether a tap on this element, which is no control, does something all the same. */
const grounds: Array<(on: Element) => boolean> = []
export const takesTaps = (takes: (on: Element) => boolean) => void grounds.push(takes)

type Press = { id: number; mouse: boolean; target: Element; control: Element | null; x: number; y: number; at: number; touches: Event[]; up?: number; slid?: boolean; pressed?: true; timer?: number }

const under = (p: Press) => document.elementFromPoint(p.x, p.y)
const scrolled = new WeakMap<EventTarget, number>()
const ended = (at: number, room: number) => room <= 0 || at <= 0 || at >= room - 1
const atEnd = (el: Element) => ended(el.scrollTop, roomIn(el)) && ended(Math.abs(el.scrollLeft), el.scrollWidth - el.clientWidth)
/** The lists it stands in that scrolled this short before the finger came down. */
const listsOf = (p: Press, ms: number) => {
  const lists: Element[] = []
  for (let el: Element | null = p.control ?? p.target; el; el = el.parentElement) if (p.at - (scrolled.get(el) ?? -Infinity) < ms) lists.push(el)
  return lists
}
const glided = (p: Press) => listsOf(p, GLIDE_MS).some((list) => !atEnd(list))
// While a list springs back, what is read of its places is some px off: a neighbour found there covers nothing.
const springs = (p: Press, now: Element | null) => listsOf(p, SPRING_MS).some((list) => atEnd(list) && (!now || list.contains(now)))
function why(p: Press, el: Element): Exclude<DeadWhy, 'beside'> {
  const now = under(p)
  if (!el.isConnected) {
    const like = now && controlOf(now)
    return like && like.tagName === el.tagName && like.className === el.className ? 'anew' : 'gone'
  }
  if (el.matches(':disabled')) return 'off'
  if (el.closest('[inert], [aria-hidden=true]')) return 'leaving'
  if (now && el.contains(now)) return !p.mouse && glided(p) ? 'glide' : 'lost'
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return 'leaving'
  return p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom && !springs(p, now) ? 'covered' : 'moved'
}
/** The button that floats beside the finger, over the list it tapped. */
const floating = (p: Press) => p.mouse ? undefined : [...document.querySelectorAll<HTMLElement>('[data-floats]')].find((el) => {
  if (!p.target.closest(el.dataset['floats']!)) return false
  const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2
  return Math.abs(p.x - x) <= Math.max(FLOAT_PX, r.width / 2) && Math.abs(p.y - y) <= Math.max(FLOAT_PX, r.height / 2) && el.contains(document.elementFromPoint(x, y))
})
/** The click he meant, where his finger was. */
function pressAfterAll(p: Press) {
  p.pressed = true
  const to = p.target.isConnected ? p.target : p.control!
  to.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: p.x, clientY: p.y, view: window }))
}

let press: Press | null = null
// The last tap that was nobody's.
let missed: Press | null = null

function pressFloating(p: Press) {
  const float = floating(p)
  if (!float) return false
  p.target = p.control = float
  pressAfterAll(p)
  return true
}
function noClick(p: Press) {
  if (p.touches.some((e) => e.defaultPrevented)) return
  const el = p.control
  // One that stopped a gliding list has done what it was for.
  if (!el) return void (!glided(p) && pressFloating(p) || (missed = p))
  const s = why(p, el), saves = (s === 'moved' || s === 'lost') && !el.matches(FIELD)
  tell({ at: p.at, el, s, ms: Math.round(p.up! - p.at), c: saves ? 1 : 0 })
  if (saves) pressAfterAll(p)
}

if (typeof window !== 'undefined') {
  const heard = { capture: true, passive: true }
  window.addEventListener('pointerdown', (e) => {
    // A second finger makes neither of them a tap.
    if (press && !press.up) return void (press = null)
    press = null
    if (!e.isTrusted || !e.isPrimary || e.button !== 0 || !(e.target instanceof Element)) return
    press = { id: e.pointerId, mouse: e.pointerType === 'mouse', target: e.target, control: controlOf(e.target), x: e.clientX, y: e.clientY, at: e.timeStamp, touches: [] }
  }, heard)
  // Whether the app refused the touch is known once everyone has heard it.
  const touch = (e: Event) => { press?.touches.push(e) }
  listen(window, 'touchstart', touch, heard)
  listen(window, 'touchend', touch, heard)
  window.addEventListener('pointercancel', () => (press = null), heard)
  // WebKit never says that a drag took the pointer: the next lift near its start would press what he dragged.
  window.addEventListener('dragstart', () => (press = null), heard)
  window.addEventListener('pointerup', (e) => {
    const p = press
    if (!p || p.id !== e.pointerId) return
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > SLOP || (!p.mouse && e.timeStamp - p.at >= HOLD_MS)) return void (press = null)
    p.up = e.timeStamp
    p.slid = e.clientX !== p.x || e.clientY !== p.y
    const last = missed
    missed = null
    // What it fell on has gone since: that tap closed something (the ground beside a sheet), and this one is the next.
    if (last && p.at - last.at < BESIDE_MS && !last.control && last.target.isConnected && !last.target.closest('[inert], [aria-hidden=true]')) {
      const px = Math.round(Math.hypot(p.x - last.x, p.y - last.y)), el = px <= BESIDE_PX && p.control
      if (el) tell({ at: p.at, el, s: 'beside', ms: Math.round(p.at - last.at), c: px })
    }
    p.timer = window.setTimeout(() => {
      if (!p.mouse && p.control && listsOf(p, SPRING_MS).some(atEnd)) return noClick(p)
      p.timer = window.setTimeout(() => noClick(p), CLICK_MS - SPRUNG_MS)
    }, SPRUNG_MS)
  }, heard)
  window.addEventListener('click', (e) => {
    const p = press
    // A key's click and a script's are nobody's finger.
    if (!p?.up || !e.isTrusted || !e.detail || e.timeStamp - p.up > CLICK_LATE_MS) return
    clearTimeout(p.timer)
    press = null
    const swallow = () => { e.stopImmediatePropagation(); e.preventDefault() }
    if (p.pressed) return swallow()
    const el = p.control
    if (!el) {
      if (pressFloating(p)) swallow()
      else if (!grounds.some((takes) => takes(p.target))) missed = p
      return
    }
    if (el.contains(e.target as Node)) return
    const s = why(p, el), there = s === 'lost' || s === 'glide', saves = (s === 'moved' || there) && !el.matches(FIELD)
    // A mouse that slid off its edge, or let go on what the press itself brought: as the browser has it.
    if (there && (p.mouse ? p.slid : !controlOf(e.target as Element))) return
    tell({ at: p.at, el, s, ms: Math.round(p.up - p.at), c: saves ? 1 : 0 })
    // Nor does the press go to a neighbour that has come into its place.
    if (saves || (!p.mouse && s !== 'anew' && controlOf(e.target as Element))) swallow()
    if (saves) pressAfterAll(p)
  }, true)
  // What scrolls once the finger is down is no glide it stopped.
  listen(window, 'scroll', (e) => { if (e.target && (!press || press.up)) scrolled.set(e.target, performance.now()) }, heard)
}
