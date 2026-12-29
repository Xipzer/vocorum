// What he last used: a key, a mouse or trackpad, a finger. Two marks on <html> say it to the stylesheets,
// and the build puts them into every rule they concern (web/last-input-css.ts), so none can forget:
//
//   data-hover  the pointer in use hovers. On while it is a mouse or a trackpad, off from the moment a
//               finger or a pencil touches. No media query can say it: an iPad has one answer for its
//               screen and its trackpad, and keeps the last thing tapped under :hover. (Its `click` after
//               a tap calls itself a mouse's, so only a move or a press is asked.) It reads `all` where the
//               device's own pointer is a mouse. On an iPad it does not, and there the trackpad only lights:
//               nothing comes up, goes or moves under it, and in a message there is no light either. Both are
//               scrolled under the pointer, and what a row can do is in its sheet, by a hold or a right click
//               (as on Discord's iPad).
//   data-keys   he moves with the keyboard, so the focus shows as a ring. On from Tab, the arrows and F6,
//               off from the next touch, click, scroll or move of the pointer. The browser's own guess
//               (:focus-visible) is not enough: a focus that code hands on after a tap counts there as the
//               keyboard's, and drew a ring round the whole chat on a phone. The focus itself is not
//               touched: it goes where it always went, for VoiceOver and for the next key.

import { listen } from './perf.ts'

const root = typeof document === 'undefined' ? null : document.documentElement
const own = typeof matchMedia === 'undefined' ? null : matchMedia('(hover: hover)')
const mark = (name: string, value: string | null) => { if (root && root.getAttribute(name) !== value) value === null ? root.removeAttribute(name) : root.setAttribute(name, value) }
const hover = (on: boolean) => mark('data-hover', on ? (own?.matches ? 'all' : '') : null)
const keys = (on: boolean) => mark('data-keys', on ? '' : null)
/** Whether a pointer over `el` brings up what is its own (a bar, a tip, a card): in a chat and in the list of
 *  channels, only a computer's. */
export const raises = (el: Element) => Boolean(own?.matches) || !el.closest('.message, .channel-list')
/** Whether the pointer in use hovers, and brings up what is `el`'s. Ask as something happens, not as it is drawn. */
export const hovers = (el: Element) => Boolean(root?.hasAttribute('data-hover')) && raises(el)
const typable = (el: EventTarget | null) => el instanceof Element && el.matches(':read-write')
/** Whether `el` has the focus and shows it: the keyboard's place, or a field he can type in. For code what
 *  :focus-visible is in a stylesheet. */
export const ringed = (el: Element) => el.matches(':focus') && (Boolean(root?.hasAttribute('data-keys')) || typable(el))
/** Whether the last thing pressed was a key that works a control, not a pointer: where the focus goes as a menu opens. */
export const byKey = () => key
let key = false
/** Whether the last thing pressed was a key, whatever it does: a shortcut too. On a touch screen only once a key was among them
 *  that no keyboard on the glass has: that one is there for a field, and goes with it. */
export const keyLast = () => typed && (Boolean(own?.matches) || hard)
let typed = false, hard = false
const hardware = (key: string) => /^(Tab|Escape|Arrow.*|F\d+|Home|End|Page.*|Control|Meta|Alt)$/.test(key)
/** Whether the pointer that comes over something stands where it last was: that came to it, he does not point at it. */
export const rests = (e: PointerEvent) => last?.x === e.clientX && last.y === e.clientY
type Point = { x: number; y: number }
let last: Point | null = null
/** Where the pointer last was, and what it last pressed. */
export const lastPlace = () => last
export const lastPressed = () => pressed
let pressed: Element | null = null

// On a Mac and an iPad Tab alone stops at fields, and Option with it at every control: that is Tab there.
// Moves the focus from anywhere, or from anywhere but a field, where it moves the caret.
const ALWAYS = ['Tab', 'F6', 'ContextMenu'], OUTSIDE = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']
const moves = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && (!e.altKey || e.key === 'Tab') && !e.isComposing &&
  (ALWAYS.includes(e.key) || (e.shiftKey && e.key === 'F10') || (OUTSIDE.includes(e.key) && !typable(e.target)))
const ROOM = 4
const cut = (el: Element) => {
  const r = el.getBoundingClientRect(), top = r.top - ROOM, left = r.left - ROOM, right = r.right + ROOM, bottom = r.bottom + ROOM
  if (top < 0 || left < 0 || right > innerWidth || bottom > innerHeight) return true
  for (let on = el.parentElement; on && on !== document.body; on = on.parentElement) {
    const { overflowX, overflowY, contain, contentVisibility } = getComputedStyle(on)
    // What is painted by itself is cut at its edge as well, though it says nothing of its overflow.
    const alone = contentVisibility === 'auto' || /paint|content|strict/.test(contain)
    if (!alone && overflowX === 'visible' && overflowY === 'visible') continue
    // What it shows ends inside its border and before its scrollbar.
    const box = on.getBoundingClientRect(), x = box.left + on.clientLeft, y = box.top + on.clientTop
    if (((alone || overflowX !== 'visible') && (left < x || right > x + on.clientWidth)) || ((alone || overflowY !== 'visible') && (top < y || bottom > y + on.clientHeight))) return true
  }
  return false
}
const works = (e: KeyboardEvent) => ['Tab', 'Enter', ' ', 'ContextMenu'].includes(e.key) || e.key.startsWith('Arrow') || (e.shiftKey && e.key === 'F10')

if (root) {
  hover(Boolean(own?.matches))
  const heard = { capture: true, passive: true }
  // Where the pointer was as the keyboard took over: a page that scrolls under a mouse at rest, or a nudged
  // desk, is no move of his.
  let at: Point | null = null, from: Point | null = null
  addEventListener('pointerdown', (e) => {
    key = typed = hard = false
    last = { x: e.clientX, y: e.clientY }
    pressed = e.target instanceof Element ? e.target.closest('button, a, [role]') : null
    hover(e.pointerType === 'mouse')
    keys(false)
  }, heard)
  listen(window, 'pointermove', (e) => {
    if (e.pointerType !== 'mouse') return
    hover(true)
    last = at = { x: e.clientX, y: e.clientY }
    from ??= at
    if (Math.hypot(at.x - from.x, at.y - from.y) > 6) keys(false)
  }, heard)
  listen(window, 'wheel', () => keys(false), heard)
  // What a key presses looks pressed until it is up, where the browser does that for buttons alone: a pill in a text.
  let down: Element | null = null
  const up = () => { down?.removeAttribute('data-down'); down = null }
  // The ring stands 2px off what it is round, and is 2px wide. Where that would be cut (a list that scrolls, a card with round
  // corners, the window's edge), it stands on the control instead.
  let ringIn: Element | null = null
  const place = (el: EventTarget | null) => {
    ringIn?.removeAttribute('data-ring-in')
    ringIn = el instanceof Element && root.hasAttribute('data-keys') && cut(el) ? el : null
    ringIn?.setAttribute('data-ring-in', '')
  }
  addEventListener('focusin', (e) => place(e.target), heard)
  addEventListener('keyup', up, true)
  addEventListener('blur', up, true)
  addEventListener('keydown', (e) => {
    if (e.target instanceof Element && (e.key === 'Enter' || e.key === ' ') && e.target.matches('.mention')) (down = e.target).setAttribute('data-down', '')
    typed = true
    if (hardware(e.key) || e.ctrlKey || e.metaKey || e.altKey) hard = true
    if (works(e)) key = true
    if (!moves(e)) return
    from = at
    if (root.hasAttribute('data-keys')) return
    keys(true)
    place(document.activeElement)
  }, true)
}
