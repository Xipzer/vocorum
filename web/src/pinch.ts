// A picture enlarged on a touch screen owns the pinch: two fingers zoom the picture, not the page
// under it, and one finger moves it about while it is larger than its fit. As Discord's viewer.
// The page's own zoom is refused over the viewer (touch-action in media.css, and WebKit's gesture
// events here): left to it, a pinch on his iPhone zoomed the whole page behind the picture too.
// Only the picture's transform moves (the compositor's work); its layout never changes.
//
// The same logic drives the Workspace kit's picture viewer (web/workspace-kit/viewer.ts; the kit
// serves this file with its types taken out, scripts/kit-shared.mjs). There it also takes the
// wheel, a mouse drag and a double tap, and zooms as far as the picture's own pixels: options
// below, all off by default so the app's viewer keeps its own double click.
//
// Its finger, pointer and wheel listeners are added through the `listen` it is given: the app
// passes the motion log's listen() (perf.ts), which times them; the kit, which has no perf.ts,
// passes plainListen. That keeps this file free of imports, so the kit's copy is this file minus
// its types.

const MAX = 5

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
  /** The wheel and a trackpad's pinch zoom about the pointer. */
  wheel?: boolean
  /** A mouse drags the zoomed picture about. */
  mouse?: boolean
  /** A double tap or double click goes from the fit to the picture's own size (or twice the fit) and back. */
  doubleTap?: boolean
}

/** The scale at which one of the picture's pixels is one CSS pixel; 1 when it is not an image or not loaded. */
export function naturalScale(picture: HTMLElement): number {
  const img = picture instanceof HTMLImageElement ? picture : picture.querySelector('img')
  if (!img || !img.naturalWidth || !picture.offsetWidth) return 1
  return img.naturalWidth / picture.offsetWidth
}

export function installPinch(layer: HTMLElement, picture: () => HTMLElement | null | undefined, skip: () => boolean, listen: Listen, options: PinchOptions = {}) {
  let el: HTMLElement | null = null
  let s = 1, tx = 0, ty = 0
  let pinch: { d: number; s: number; left: number; top: number; px: number; py: number } | null = null
  let pan: { x: number; y: number; tx: number; ty: number } | null = null
  let lastTap: { at: number; x: number; y: number } | null = null
  // Where a one-finger touch began: a touch that moved is not a tap, zoomed or not.
  let down1: { x: number; y: number } | null = null
  let touchedAt = -Infinity
  const limit = () => (el && options.max ? Math.max(1, options.max(el)) : MAX)
  const write = (glide: boolean) => {
    if (!el) return
    el.style.transition = glide ? 'transform 250ms cubic-bezier(0.32, 0.72, 0, 1)' : 'none'
    el.style.transformOrigin = '0 0'
    el.style.transform = s === 1 && !tx && !ty ? '' : `translate(${tx}px, ${ty}px) scale(${s})`
    layer.toggleAttribute('data-pinched', s > 1)
  }
  const reset = () => { s = 1; tx = 0; ty = 0; write(true) }
  // The picture under the pointer, taken up afresh when it changed (the viewer stepped to the next).
  const take = () => {
    const pic = picture()
    if (!pic || skip()) return false
    if (pic !== el) { if (el) el.style.transform = ''; el = pic; s = 1; tx = 0; ty = 0 }
    return true
  }
  const two = (t: TouchList) => ({ d: Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY), x: (t[0]!.clientX + t[1]!.clientX) / 2, y: (t[0]!.clientY + t[1]!.clientY) / 2 })
  // Once zoomed, the picture moved about stays over the screen: no edge of it comes in from the side
  // it reaches past.
  const keep = () => {
    if (!el) return
    const w = el.offsetWidth * s, h = el.offsetHeight * s
    const left = el.getBoundingClientRect().left - tx, top = el.getBoundingClientRect().top - ty
    const fit = (t: number, at: number, size: number, view: number) => (size <= view ? view / 2 - at - size / 2 : Math.min(-at, Math.max(view - at - size, t)))
    tx = fit(tx, left, w, window.innerWidth)
    ty = fit(ty, top, h, window.innerHeight)
  }
  // Zoom to `to`, keeping the point (x, y) of the screen over the same point of the picture.
  // Reads the picture's box twice (here and in keep): fine for the kit's wheel; measure it before
  // the app's viewer turns the wheel on.
  const zoomAt = (to: number, x: number, y: number, glide: boolean) => {
    if (!el) return
    const r = el.getBoundingClientRect()
    const left = r.left - tx, top = r.top - ty
    const px = (x - left - tx) / s, py = (y - top - ty) / s
    s = Math.min(limit(), Math.max(1, to))
    if (s <= 1.02) return reset()
    tx = x - left - px * s
    ty = y - top - py * s
    keep()
    write(glide)
  }
  // Double: from the fit to the picture's own pixels (at least twice the fit), and back.
  const toggle = (x: number, y: number) => {
    if (s > 1.02) return reset()
    zoomAt(Math.max(2, naturalScale(el!)), x, y, true)
  }
  const start = (e: TouchEvent) => {
    // Times here are the events' own (timeStamp, on performance.now()'s clock), never the wall clock's,
    // which a time sync steps: a step between a touch and its click let a ghost click through.
    touchedAt = e.timeStamp
    down1 = e.touches.length === 1 ? { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY } : null
    if (!take()) return
    if (e.touches.length >= 2) {
      const g = two(e.touches)
      const r = el!.getBoundingClientRect()
      const left = r.left - tx, top = r.top - ty
      pinch = { d: g.d || 1, s, left, top, px: (g.x - left - tx) / s, py: (g.y - top - ty) / s }
      pan = null
      lastTap = null
    } else if (e.touches.length === 1 && s > 1) {
      pan = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, tx, ty }
    }
  }
  const move = (e: TouchEvent) => {
    if (pinch && e.touches.length >= 2) {
      if (e.cancelable) e.preventDefault()
      const g = two(e.touches)
      s = Math.min(limit(), Math.max(0.6, pinch.s * (g.d / pinch.d)))
      // The point that was between the fingers stays between them.
      tx = g.x - pinch.left - pinch.px * s
      ty = g.y - pinch.top - pinch.py * s
      write(false)
    } else if (pan && e.touches.length === 1) {
      if (e.cancelable) e.preventDefault()
      tx = pan.tx + e.touches[0]!.clientX - pan.x
      ty = pan.ty + e.touches[0]!.clientY - pan.y
      write(false)
    }
  }
  const end = (e: TouchEvent) => {
    const moved = !down1 || !e.changedTouches[0] || Math.hypot(e.changedTouches[0].clientX - down1.x, e.changedTouches[0].clientY - down1.y) > 10
    const pinching = Boolean(pinch)
    if (e.touches.length < 2) pinch = null
    if (e.touches.length === 0) pan = null
    // A double tap: two short taps close together, one finger each.
    if (options.doubleTap && !pinching && !moved && e.touches.length === 0 && e.changedTouches.length === 1 && el) {
      const t = e.changedTouches[0]!, now = e.timeStamp
      if (lastTap && now - lastTap.at < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30) {
        lastTap = null
        if (e.cancelable) e.preventDefault()
        return toggle(t.clientX, t.clientY)
      }
      lastTap = { at: now, x: t.clientX, y: t.clientY }
    }
    if (pinch || pan) return
    if (s <= 1.02) return reset()
    keep()
    write(true)
    // A finger still down after a pinch moves it on.
    if (e.touches.length === 1) pan = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, tx, ty }
  }
  const refuse = (e: Event) => e.preventDefault()
  // The wheel, and a trackpad's pinch (a wheel with ctrlKey), zoom about the pointer.
  const wheel = (e: WheelEvent) => {
    if (!take()) return
    e.preventDefault()
    const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
    zoomAt(s * Math.exp(-step * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY, false)
  }
  let drag: { id: number; x: number; y: number; tx: number; ty: number; moved: boolean } | null = null
  let dragged = -Infinity
  const down = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !take() || s <= 1) return
    e.preventDefault()
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, tx, ty, moved: false }
    layer.setPointerCapture?.(e.pointerId)
    layer.toggleAttribute('data-dragging', true)
  }
  const over = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    tx = drag.tx + e.clientX - drag.x
    ty = drag.ty + e.clientY - drag.y
    drag.moved ||= Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4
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
  layer.addEventListener('gesturestart', refuse)
  layer.addEventListener('gesturechange', refuse)
  if (options.wheel) off.push(listen(layer, 'wheel', wheel, { passive: false }))
  if (options.mouse) {
    layer.addEventListener('pointerdown', down)
    off.push(listen(layer, 'pointermove', over))
    layer.addEventListener('pointerup', up)
    layer.addEventListener('pointercancel', up)
  }
  if (options.doubleTap) layer.addEventListener('dblclick', dbl)
  return {
    // Drop the old contact geometry without losing a deliberate zoom.
    interrupt: () => {
      down1 = lastTap = null
      if (!pinch && !pan) return
      pinch = pan = null
      if (s <= 1.02) return reset()
      keep()
      write(false)
    },
    reset: () => { if (el) { s = 1; tx = 0; ty = 0; write(false) } },
    /** How far it is zoomed now: 1 at its fit. */
    scale: () => s,
    /** Zoom by a factor about the middle of the screen (keys + and -). */
    zoomBy: (factor: number) => { if (take()) zoomAt(s * factor, window.innerWidth / 2, window.innerHeight / 2, true) },
    /** Whether a mouse drag just ended: the click that follows it is not a tap. */
    justDragged: () => performance.now() - dragged < 300,
    stop: () => {
      for (const remove of off) remove()
      layer.removeEventListener('touchcancel', end)
      layer.removeEventListener('gesturestart', refuse)
      layer.removeEventListener('gesturechange', refuse)
      layer.removeEventListener('pointerdown', down)
      layer.removeEventListener('pointerup', up)
      layer.removeEventListener('pointercancel', up)
      layer.removeEventListener('dblclick', dbl)
    },
  }
}
