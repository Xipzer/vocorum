// One finger, one gesture. A touch can turn into a move (a scroll, a swipe between pages, a
// sheet drawn up or down, a pinch), a long press, or a selection of text, and each of those was
// decided by its own code: a finger held a little too long on its way into a swipe was all three
// at once, and the touch that opened a sheet went on scrolling and swiping the page under it.
// Here the first to take the touch has it until every finger is up:
//   a move ends a waiting long press (wait) and lets no selection start;
//   a long press (take) or a layer that opens under a still finger (seize) ends the touch for
//   everything else: no handler hears another move of it, and the page does not scroll;
//   a selection, where text can be selected, keeps the finger for itself.
// Nothing that swipes or drags asks: it stops hearing moves. A long press is longPress() here, the
// one wait for a hold in the app: whatever shows something for a finger that rests (a message's
// sheet, a picture's, a server's, the ways to send, a photo held up) waits through it, so each
// ends for the same reasons and none fires in the middle of a pinch. usePress (Sheet.tsx) is its
// usual caller, and also marks what it is on (data-press) so that text there is not selectable
// on a touch screen (12-status-dots.css): where a long press means something, it is not a selection.

import { listen } from './perf.ts'

export type Gesture = 'move' | 'press' | 'layer' | 'select'

/** How far a finger may wander and still be a press. */
export const SLOP = 10
/** How long a finger rests before it is a long press. */
export const HOLD_MS = 500

let down: { x: number; y: number } | null = null
let won: Gesture | null = null
const waiting = new Set<() => void>()

function win(kind: Gesture) {
  won = kind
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

/** A long press, for every surface: `fire` runs once a finger has rested for the hold's time and
 *  the touch has become nothing else. The wait ends, unfired, the moment the touch is another
 *  gesture's: the finger moved past the slop, a second finger landed (anywhere on the screen, and
 *  also together with the first), text was selected, a layer opened under it. A finger that comes
 *  down while a pinch or a pan still has a finger on the screen waits in vain: that touch is the
 *  move's until every finger is up. Returns what calls the wait off (the finger lifted).
 *  `when`: a reason of the surface's own not to fire, asked before the touch is taken.
 *  `lost`: told when the wait ended because the touch went to another gesture. */
export function longPress(fire: () => void, options: { ms?: number; when?: () => boolean; lost?: () => void } = {}): () => void {
  let timer: number | undefined
  const off = () => {
    window.clearTimeout(timer)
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
    const t = e.touches[0]!
    if (e.touches.length === 1) {
      down = { x: t.clientX, y: t.clientY }
      won = null
      return
    }
    // More than one finger is a pinch, never a press. Fingers that land together come as one
    // touchstart (WebKit): no first finger was seen alone, and with nobody known to be down a
    // long press under one of them took the touch in the middle of the pinch.
    down ??= { x: t.clientX, y: t.clientY }
    if (!won) win('move')
  }, { capture: true, passive: true })
  listen(window, 'touchmove', (e) => {
    if (!down) return
    if (won === 'press' || won === 'layer') {
      if (e.cancelable) e.preventDefault()
      return e.stopImmediatePropagation()
    }
    if (won === 'select') return e.stopImmediatePropagation()
    const t = e.touches[0]
    if (!won && t && Math.hypot(t.clientX - down.x, t.clientY - down.y) > SLOP) win('move')
  }, { capture: true, passive: false })
  const lift = (e: TouchEvent) => {
    if (e.touches.length) return
    down = null
    won = null
  }
  listen(window, 'touchend', lift, { capture: true, passive: true })
  window.addEventListener('touchcancel', lift, { capture: true, passive: true })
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
