// A picture enlarged on a touch screen owns the pinch: two fingers zoom the picture, not the page
// under it, and one finger moves it about while it is larger than its fit. As Discord's viewer.
// The page's own zoom is refused over the viewer (touch-action in media.css, and WebKit's gesture
// events here): left to it, a pinch on an iPhone zoomed the whole page behind the picture too.
// Only the picture's transform moves; its layout never changes. While it moves it is on a layer of its own, so a step slides
// what is drawn already instead of drawing it again. At rest it is drawn into the page once more, at the size it has: a photo
// held upright, an SVG and a document's page are drawn on a layer for its fit alone, and enlarged on one they are not sharp.
//
// The same logic drives the Workspace kit's picture viewer (web/workspace-kit/viewer.ts; the kit
// serves this file with its types taken out, scripts/kit-shared.mjs). There it also takes the
// wheel, a mouse drag and a double tap, and zooms as far as the picture's own pixels: options
// below, all off by default so the app's viewer keeps its own double click.
//
// Its finger, pointer and wheel listeners are added through the `listen` it is given: the app
// passes the motion log's listen() (perf.ts), which times them; the kit, which has no perf.ts,
// passes plainListen. Its one import, finger-speed.ts, is written into the kit's copy, which is this
// file minus its types.

import { fingerSpeed } from './finger-speed.ts'

const MAX = 5
// A zoomed picture let go of while it moves goes on as an iPhone's own scrolling does: it loses 0.2% of its speed each ms,
// which carries it 500 ms' worth of that speed. The curve leaves at the finger's speed when it lasts SLOPE times as long as
// its way takes at it (the first rise of LEAVE), and is all but at rest long before its end.
const COAST = 500, LEAVE = 'cubic-bezier(0.16, 1, 0.3, 1)', SLOPE = 6.25
const GLIDE = 250
// Once nothing has moved it for this long, it rests. Two pinches in a row are one move.
const REST = 150
// WebKit wipes the place of what has moved by whole px, reckoned from a place and a size each cut down to 1/64 px. A right
// or lower edge a hair past a whole px is drawn on the next row of the screen too, which is not wiped: it stayed on the
// black as a line. So such an edge is laid on the whole px it is a hair past; one that stands on a whole px stays there. A
// layer alone does not do it: it is taken from such a place, and an iPhone short of memory gives a page none.
const HAIR = 1 / 16
const pastHair = (edge: number, view: number) => { const by = edge - Math.floor(edge); return edge < view && by < HAIR ? by : 0 }

type ListenEvents = { touchstart: TouchEvent; touchmove: TouchEvent; touchend: TouchEvent; pointermove: PointerEvent; wheel: WheelEvent }
/** Adds a listener and returns what takes it off: perf.ts listen() in the app, plainListen in the kit. */
export type Listen = <K extends keyof ListenEvents>(target: EventTarget, type: K, fn: (e: ListenEvents[K]) => void, options?: boolean | AddEventListenerOptions) => () => void
/** A listen() that only adds the listener, for where there is no motion log (the kit's pages). */
export const plainListen: Listen = (target, type, fn, options) => {
  target.addEventListener(type, fn as EventListener, options)
  return () => target.removeEventListener(type, fn as EventListener, options)
}

export type PinchOptions = {
  /** How far it may zoom, for the picture as it is drawn now (default 5 times its fit). */
  max?: (picture: HTMLElement) => number
  /** The wheel and a trackpad's pinch zoom about the pointer. `pan`: the pinch alone, and a wheel, or two fingers on a
   *  trackpad, moves the enlarged picture about. */
  wheel?: boolean | 'pan'
  /** A mouse drags the zoomed picture about. */
  mouse?: boolean
  /** A double tap or double click goes from the fit to `full` and back; `touch`: a finger's alone. */
  doubleTap?: boolean | 'touch'
  /** Where a double tap goes, in times its fit (default the picture's own pixels, at least twice). */
  full?: (picture: HTMLElement) => number
  /** Told once fingers or a double tap have left it at another size, in times its fit. */
  onRest?: (scale: number) => void
  /** Its small copy, which goes along under it while it moves: of a large one an engine draws only the pieces it is in time
   *  for, and leaves the others empty. */
  under?: () => HTMLElement | null | undefined
  /** Whether motion is unwanted: it stays where it is let go of. */
  still?: () => boolean
}

/** The scale at which one of the picture's pixels is one CSS pixel; 1 when it is not an image or not loaded. */
export function naturalScale(picture: HTMLElement): number {
  const img = picture instanceof HTMLImageElement ? picture : picture.querySelector('img')
  if (!img || !img.naturalWidth || !picture.offsetWidth) return 1
  return img.naturalWidth / picture.offsetWidth
}

type Room = { x: [number, number]; y: [number, number] }
// Past its edge a picture follows the finger less and less, as an iPhone's scroll does, and what was so held back.
const beyond = (d: number, view: number) => view * (1 - 1 / ((d * 0.55) / view + 1))
const pulled = (d: number, view: number) => (view / 0.55) * (1 / (1 - Math.min(d / view, 0.95)) - 1)
const soft = (t: number, [lo, hi]: [number, number], view: number) => (lo === hi ? lo : t < lo ? lo - beyond(lo - t, view) : t > hi ? hi + beyond(t - hi, view) : t)
const hard = (t: number, [lo, hi]: [number, number], view: number) => (lo === hi ? lo : t < lo ? lo - pulled(lo - t, view) : t > hi ? hi + pulled(t - hi, view) : t)
const within = (t: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, t))

export function installPinch(layer: HTMLElement, picture: () => HTMLElement | null | undefined, skip: () => boolean, listen: Listen, options: PinchOptions = {}) {
  let el: HTMLElement | null = null
  let s = 1, tx = 0, ty = 0
  let pinch: { d: number; s: number; left: number; top: number; px: number; py: number; x: number; y: number } | null = null
  let pan: { x: number; y: number; tx: number; ty: number; room: Room } | null = null
  // A move under way, until when, and whether it is a coast, which a finger stops where it is.
  let moving = 0, coasting = false, rested = 1, drawn = ''
  let resting: number | undefined
  // Its box without its transform, as last measured (place).
  let lies = { left: 0, top: 0, width: 0, height: 0 }
  let drag: { id: number; x: number; y: number; tx: number; ty: number; moved: boolean } | null = null
  // Whether this stroke has been taken from the picture (interrupt): what is left of it moves nothing.
  let dropped = false
  const across = fingerSpeed(), along = fingerSpeed()
  const still = options.still ?? (() => false)
  let lastTap: { at: number; x: number; y: number } | null = null
  // Where a one-finger touch began: a touch that moved is not a tap, zoomed or not.
  let down1: { x: number; y: number } | null = null
  let touchedAt = -Infinity
  const limit = () => (el && options.max ? Math.max(1, options.max(el)) : MAX)
  // Its layer is given back once it rests and nothing holds it.
  const settle = () => {
    window.clearTimeout(resting)
    resting = window.setTimeout(() => {
      if (!el || pinch || pan || drag) return
      el.style.willChange = ''
      beneath(false)
      rest()
    }, Math.max(0, moving - performance.now()) + REST)
  }
  let copy: HTMLElement | null | undefined
  const beneath = (moves: boolean) => {
    if (!moves) {
      if (copy) copy.style.visibility = copy.style.willChange = copy.style.transition = copy.style.transform = ''
      return void (copy = null)
    }
    if (!(copy ??= options.under?.())) return
    const { transition, transformOrigin, transform } = el!.style
    Object.assign(copy.style, { visibility: 'visible', willChange: 'transform', transition, transformOrigin, transform })
  }
  const write = (glide: boolean, ms = GLIDE, ease = 'cubic-bezier(0.32, 0.72, 0, 1)') => {
    if (!el) return
    if (s !== 1 || tx || ty) {
      tx -= pastHair(lies.left + tx + lies.width * s, window.innerWidth)
      ty -= pastHair(lies.top + ty + lies.height * s, window.innerHeight)
    }
    const to = s === 1 && !tx && !ty ? '' : `translate(${tx}px, ${ty}px) scale(${s})`
    // Left where it is, nothing is under way.
    moving = glide && to !== drawn && !still() ? performance.now() + ms : 0
    if (to !== drawn) el.style.willChange = 'transform'
    drawn = to
    coasting = false
    el.style.transition = moving ? `transform ${ms}ms ${ease}` : 'none'
    el.style.transformOrigin = '0 0'
    el.style.transform = to
    if (el.style.willChange) beneath(true)
    layer.toggleAttribute('data-pinched', s > 1)
    settle()
  }
  const rest = () => { if (s !== rested) options.onRest?.(rested = s) }
  const reset = () => { s = 1; tx = 0; ty = 0; write(true); rest() }
  // Stops a move under way where it is seen now.
  const hold = () => {
    if (!el || performance.now() >= moving) return
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform)
    s = m.a; tx = m.e; ty = m.f
    write(false)
  }
  // Where the picture lies without its transform. Only while no move is under way, and before tx and ty change.
  const place = () => { const r = el!.getBoundingClientRect(); return lies = { left: r.left - tx, top: r.top - ty, width: r.width / s, height: r.height / s } }
  // The picture under the pointer, taken up afresh when it changed (the viewer stepped to the next).
  const take = () => {
    const pic = picture()
    if (!pic || skip()) return false
    if (pic !== el) { if (el) el.style.transform = el.style.willChange = ''; beneath(false); el = pic; s = rested = 1; tx = ty = moving = 0; drawn = '' }
    return true
  }
  /** Whether that is a button over the picture. */
  const control = (at: EventTarget | null) => {
    const button = at instanceof Element ? at.closest('button, a, input, [role="button"]') : null
    return Boolean(button && !button.contains(el))
  }
  const two = (t: TouchList) => ({ d: Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY), x: (t[0]!.clientX + t[1]!.clientX) / 2, y: (t[0]!.clientY + t[1]!.clientY) / 2 })
  // How far the zoomed picture may be moved about: no edge of it comes in from the side it reaches past, and one that has
  // room on the screen stands in its middle.
  const room = ({ left, top }: { left: number; top: number }): Room => {
    const way = (at: number, size: number, view: number): [number, number] => (size <= view ? [view / 2 - at - size / 2, view / 2 - at - size / 2] : [view - at - size, -at])
    return { x: way(left, el!.offsetWidth * s, window.innerWidth), y: way(top, el!.offsetHeight * s, window.innerHeight) }
  }
  const keep = (at = place()) => {
    if (!el) return
    const r = room(at)
    tx = within(tx, r.x)
    ty = within(ty, r.y)
  }
  // Zoom to `to`, keeping the point (x, y) of the screen over the same point of the picture.
  // Reads the picture's box: fine for the kit's wheel; measure it before the app's viewer turns the wheel on.
  const zoomAt = (to: number, x: number, y: number, glide: boolean) => {
    if (!el) return
    hold()
    const at = place(), { left, top } = at
    const px = (x - left - tx) / s, py = (y - top - ty) / s
    s = Math.min(limit(), Math.max(1, to))
    if (s <= 1.02) return reset()
    tx = x - left - px * s
    ty = y - top - py * s
    keep(at)
    write(glide)
    if (glide) rest()
  }
  // Double: from the fit to the picture's own pixels (at least twice the fit), and back.
  const toggle = (x: number, y: number) => {
    if (s > 1.02) return reset()
    zoomAt(options.full?.(el!) ?? Math.max(2, naturalScale(el!)), x, y, true)
  }
  // One finger takes the zoomed picture, once it has come to its size.
  const grab = (e: TouchEvent) => {
    if (s <= 1 || performance.now() < moving) return
    const { clientX: x, clientY: y } = e.touches[0]!, r = room(place())
    pan = { x, y, tx: hard(tx, r.x, window.innerWidth), ty: hard(ty, r.y, window.innerHeight), room: r }
    across.start(x, e.timeStamp)
    along.start(y, e.timeStamp)
  }
  const start = (e: TouchEvent) => {
    // Times here are the events' own (timeStamp, on performance.now()'s clock), never the wall clock's,
    // which a time sync steps: a step between a touch and its click let a ghost click through.
    touchedAt = e.timeStamp
    dropped = false
    down1 = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null
    if (!take()) return
    if (e.touches.length >= 2) {
      hold()
      const g = two(e.touches)
      const { left, top } = place()
      const most = limit()
      pinch = { d: g.d || 1, s: s > most ? most * (1 + pulled(s / most - 1, 1)) : s, left, top, px: (g.x - left - tx) / s, py: (g.y - top - ty) / s, x: g.x, y: g.y }
      pan = null
      lastTap = null
    } else if (e.touches.length === 1) {
      if (coasting) hold()
      grab(e)
    }
  }
  const move = (e: TouchEvent) => {
    if (pinch && e.touches.length >= 2) {
      if (e.cancelable) e.preventDefault()
      const g = two(e.touches)
      const most = limit(), to = Math.max(0.6, pinch.s * (g.d / pinch.d))
      // Past its most it gives less and less, and comes back as it is let go of.
      s = to > most ? most * (1 + beyond(to / most - 1, 1)) : to
      pinch.x = g.x
      pinch.y = g.y
      // The point that was between the fingers stays between them.
      tx = g.x - pinch.left - pinch.px * s
      ty = g.y - pinch.top - pinch.py * s
      write(false)
    } else if (e.touches.length === 1 && s > 1) {
      if (e.cancelable) e.preventDefault()
      if (!pan) return dropped ? undefined : grab(e)
      const { clientX: x, clientY: y } = e.touches[0]!
      across.add(x, e.timeStamp)
      along.add(y, e.timeStamp)
      tx = soft(pan.tx + x - pan.x, pan.room.x, window.innerWidth)
      ty = soft(pan.ty + y - pan.y, pan.room.y, window.innerHeight)
      write(false)
    }
  }
  // Let go of while it moves, it goes on at the finger's speed and comes to rest by itself, at its edge at the latest.
  const coast = ({ room }: { room: Room }, t: number) => {
    const from = { tx, ty }, inX = within(tx, room.x), inY = within(ty, room.y)
    let vx = still() ? 0 : across.at(t), vy = still() ? 0 : along.at(t)
    // Pulled past an edge, it only comes back.
    if (inX !== tx || inY !== ty) { tx = inX; ty = inY; return write(true) }
    if (Math.hypot(vx, vy) < 0.05) return
    // The faster way decides how long; one that is at its edge already does not go.
    if (within(tx + vx * COAST, room.x) === tx) vx = 0
    if (within(ty + vy * COAST, room.y) === ty) vy = 0
    const time = Math.abs(vx) >= Math.abs(vy) ? vx && (within(tx + vx * COAST, room.x) - tx) / vx : (within(ty + vy * COAST, room.y) - ty) / vy
    if (!time) return
    tx = within(tx + vx * time, room.x)
    ty = within(ty + vy * time, room.y)
    // Off from where the last move put it, drawn or not.
    void getComputedStyle(el!).transform
    if (tx !== from.tx || ty !== from.ty) { write(true, SLOPE * time, LEAVE); coasting = true }
  }
  const end = (e: TouchEvent) => {
    const moved = !down1 || !e.changedTouches[0] || Math.hypot(e.changedTouches[0].clientX - down1.x, e.changedTouches[0].clientY - down1.y) > 10
    const pinched = pinch, pinching = Boolean(pinch), panned = pan
    if (e.touches.length < 2) pinch = null
    if (e.touches.length === 0) pan = null
    settle()
    // A double tap: two short taps close together, one finger each.
    if (options.doubleTap && !pinching && !moved && e.touches.length === 0 && e.changedTouches.length === 1 && el) {
      const t = e.changedTouches[0]!, now = e.timeStamp
      // A press on a button over the picture is the button's, however soon the next one comes.
      if (control(e.target)) lastTap = null
      else if (lastTap && now - lastTap.at < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30) {
        lastTap = null
        if (e.cancelable) e.preventDefault()
        return toggle(t.clientX, t.clientY)
      } else lastTap = { at: now, x: t.clientX, y: t.clientY }
    }
    if (pinch || pan) return
    if (panned && !pinching) return coast(panned, moved && e.type === 'touchend' ? e.timeStamp : Infinity)
    if (!pinching || !el) return
    if (s <= 1.02) return reset()
    const most = limit()
    const at = place()
    if (s > most && pinched) {
      s = most
      tx = pinched.x - pinched.left - pinched.px * s
      ty = pinched.y - pinched.top - pinched.py * s
    }
    // A finger still down after a pinch moves it on (grab), once it stands.
    keep(at)
    write(true)
    rest()
  }
  // A trackpad's pinch where the engine tells of it as a gesture (WebKit). Fingers on the glass send the same events beside
  // their own, and are heard by those.
  let spread = 0
  const gesture = (e: Event) => {
    e.preventDefault()
    const { scale = 1, clientX = 0, clientY = 0 } = e as Event & { scale?: number; clientX?: number; clientY?: number }
    if (e.type === 'gesturestart') spread = options.wheel && !pinch && !down1 && take() ? s : 0
    else if (spread && !pinch) zoomAt(spread * scale, clientX, clientY, false)
  }
  // The wheel, and a trackpad's pinch (a wheel with ctrlKey), zoom about the pointer.
  const wheel = (e: WheelEvent) => {
    if (!take()) return
    e.preventDefault()
    const line = e.deltaMode === 1 ? 16 : 1, step = e.deltaY * line
    if (options.wheel === 'pan' && !e.ctrlKey) {
      hold()
      if (s <= 1) return
      const r = room(place())
      tx = within(tx - e.deltaX * line, r.x)
      ty = within(ty - step, r.y)
      return write(false)
    }
    zoomAt(s * Math.exp(-step * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY, false)
  }
  let dragged = -Infinity
  const down = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !take() || s <= 1 || control(e.target)) return
    e.preventDefault()
    hold()
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, tx, ty, moved: false }
  }
  const over = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    tx = drag.tx + e.clientX - drag.x
    ty = drag.ty + e.clientY - drag.y
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) {
      drag.moved = true
      // Taken only now: a press that moves nothing is a click on what lies under it.
      layer.setPointerCapture?.(e.pointerId)
      layer.toggleAttribute('data-dragging', true)
    }
    write(false)
  }
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    if (drag.moved) dragged = e.timeStamp
    drag = null
    layer.removeAttribute('data-dragging')
    keep()
    write(true)
  }
  const dbl = (e: MouseEvent) => {
    // A touch's own double tap is handled above; a browser may also make a dblclick of it.
    if (e.timeStamp - touchedAt < 800 || !take()) return
    e.preventDefault()
    toggle(e.clientX, e.clientY)
  }
  const off = [
    listen(layer, 'touchstart', start, { passive: true }),
    listen(layer, 'touchmove', move, { passive: false }),
    listen(layer, 'touchend', end),
  ]
  layer.addEventListener('touchcancel', end)
  layer.addEventListener('gesturestart', gesture)
  layer.addEventListener('gesturechange', gesture)
  if (options.wheel) off.push(listen(layer, 'wheel', wheel, { passive: false }))
  if (options.mouse) {
    layer.addEventListener('pointerdown', down)
    off.push(listen(layer, 'pointermove', over))
    layer.addEventListener('pointerup', up)
    layer.addEventListener('pointercancel', up)
  }
  if (options.doubleTap === true) layer.addEventListener('dblclick', dbl)
  return {
    // Drop the old contact geometry without losing a deliberate zoom.
    interrupt: () => {
      down1 = lastTap = null
      dropped = true
      const held = pinch || pan
      pinch = pan = null
      settle()
      if (!el || (!held && s <= 1)) return
      if (s <= 1.02) return reset()
      hold()
      keep()
      write(false)
    },
    reset: () => { if (el) { s = 1; tx = 0; ty = 0; write(false); rest() } },
    /** From its fit to `full` and back, about a place on the screen or its middle. */
    toggle: (x = window.innerWidth / 2, y = window.innerHeight / 2) => { if (take()) toggle(x, y) },
    /** Whether the finger took it up at an edge: nothing of it lies further that way, `before` to its left, `after` to its right. */
    edges: () => ({ before: Boolean(pan && pan.tx >= pan.room.x[1] - 1), after: Boolean(pan && pan.tx <= pan.room.x[0] + 1) }),
    /** How far it is zoomed now: 1 at its fit. */
    scale: () => s,
    /** Zoom by a factor about the middle of the screen (keys + and -). */
    zoomBy: (factor: number) => { if (take()) zoomAt(s * factor, window.innerWidth / 2, window.innerHeight / 2, true) },
    /** Whether a mouse drag just ended: the click that follows it is not a tap. */
    justDragged: () => performance.now() - dragged < 300,
    stop: () => {
      window.clearTimeout(resting)
      if (el) el.style.willChange = ''
      beneath(false)
      for (const remove of off) remove()
      layer.removeEventListener('touchcancel', end)
      layer.removeEventListener('gesturestart', gesture)
      layer.removeEventListener('gesturechange', gesture)
      layer.removeEventListener('pointerdown', down)
      layer.removeEventListener('pointerup', up)
      layer.removeEventListener('pointercancel', up)
      layer.removeEventListener('dblclick', dbl)
    },
  }
}
