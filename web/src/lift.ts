// Taking something along: dragged with a mouse, or held and dragged with a finger or a pen (the hold opens its menu, and
// moving on from it takes it along). Where it lands and how it is drawn is its surface's: a server or a folder in the
// rail (rail-drag.ts), a row of a list he puts in order (row-order.ts).

import { useEffect, useRef } from 'react'
import { dragging, SLOP, swallowRelease } from './gesture.ts'
import { haptic, prepareHaptic } from './haptics.ts'
import { listen } from './perf.ts'

// How far a mouse goes before a press is a drag, and how near its ends the list scrolls, by at most so many px a
// millisecond.
const MOUSE_SLOP = 4, EDGE = 48, SPEED = 0.7

type Spot = { x: number; y: number }
/** One on its way. `to`: where the pointer is, told again as the list scrolls under it. `over`: it ended, once; `kept`: he
 *  let it go, and did not break it off. */
export type Carry = { to: (at: Spot) => void; over: (kept: boolean) => void }
type Press = { id: string; el: HTMLElement; pointer: number; x: number; y: number; held: boolean }

/** `scroller`: what scrolls as it comes near its ends. `take`: one is lifted, from where he pressed it; null where it cannot go. */
export function useLift(scroller: () => HTMLElement | null, on: boolean, take: (id: string, from: Spot) => Carry | null) {
  const taking = useRef(take)
  taking.current = take
  const press = useRef<Press | null>(null)
  const off = useRef<(() => void) | null>(null)
  useEffect(() => () => off.current?.(), [])

  const begin = (p: Press, start: PointerEvent) => {
    const box = scroller(), carry = box && taking.current(p.id, p)
    if (!box || !carry) return
    const foot = parseFloat(getComputedStyle(box).scrollPaddingBottom) || 0
    let at = { x: start.clientX, y: start.clientY }, frame = 0, last = 0
    // Near an end of the list it scrolls, the faster the nearer, for as long as the pointer stays there.
    const pull = () => {
      const b = box.getBoundingClientRect(), up = b.top + EDGE - at.y, down = at.y - (b.bottom - foot - EDGE)
      return Math.max(-1, Math.min(1, (up > 0 ? -up : Math.max(0, down)) / EDGE)) * SPEED
    }
    const scroll = (time: number) => {
      const by = pull(), top = box.scrollTop
      box.scrollTop = top + by * Math.min(34, last ? time - last : 16)
      last = time
      if (box.scrollTop !== top) carry.to(at)
      frame = by ? requestAnimationFrame(scroll) : 0
      if (!by) last = 0
    }
    const end = (kept: boolean) => {
      stop()
      carry.over(kept)
    }
    const letGo = dragging(() => end(false))
    const heard = new AbortController(), options = { capture: true, signal: heard.signal }
    const offMove = listen(window, 'pointermove', (e) => {
      if (e.pointerId !== p.pointer) return
      at = { x: e.clientX, y: e.clientY }
      carry.to(at)
      if (!frame && pull()) frame = requestAnimationFrame(scroll)
    }, { capture: true, passive: true })
    window.addEventListener('pointerup', (e) => { if (e.pointerId === p.pointer) end(true) }, options)
    window.addEventListener('pointercancel', (e) => { if (e.pointerId === p.pointer) end(false) }, options)
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      end(false)
    }, options)
    const stop = () => {
      off.current = null
      cancelAnimationFrame(frame)
      offMove()
      heard.abort()
      letGo()
      delete document.documentElement.dataset['lift']
    }
    off.current?.()
    off.current = stop
    // Its moves stay the page's over a Workspace page beside it, and its lift presses nothing.
    try { p.el.setPointerCapture(p.pointer) } catch { /* let go already */ }
    swallowRelease()
    document.documentElement.dataset['lift'] = ''
    if (p.held) haptic('light')
    carry.to(at)
  }

  const onPointerDown = (id: string, e: React.PointerEvent<HTMLElement>) => {
    if (!on || !e.isPrimary || e.button !== 0) return
    const mouse = e.pointerType === 'mouse'
    const p: Press = press.current = { id, el: e.currentTarget, pointer: e.pointerId, x: e.clientX, y: e.clientY, held: false }
    const heard = new AbortController(), options = { capture: true, signal: heard.signal }
    const forget = () => {
      offMove()
      heard.abort()
      scroller()?.removeAttribute('data-held')
      if (press.current === p) press.current = null
    }
    const offMove = listen(window, 'pointermove', (m) => {
      if (m.pointerId !== p.pointer || (!mouse && !p.held)) return
      if (Math.hypot(m.clientX - p.x, m.clientY - p.y) <= (mouse ? MOUSE_SLOP : SLOP)) return
      forget()
      begin(p, m)
    }, { capture: true, passive: true })
    window.addEventListener('pointerup', forget, options)
    window.addEventListener('pointercancel', forget, options)
  }
  /** Its menu has opened under a finger that is still down: moving on from here takes it along. The list does not
   *  scroll under it (data-held). */
  const held = (id: string) => {
    if (press.current?.id !== id) return
    press.current.held = true
    scroller()?.setAttribute('data-held', '')
    prepareHaptic('light')
  }
  return { held, onPointerDown, /** It is gone from the list: nothing is on its way any more. */ drop: () => off.current?.() }
}
