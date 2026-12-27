// Things that stand side by side and make room for one another: the faces of a call, the buttons under it. One comes or
// goes and all of them have their new places and sizes at once; what he sees goes there from where it stood, in the time a
// new message glides in, and what is new comes up in its place. In one frame all of it leapt. What is in a thing (its name, its
// face) goes along with it, and only the rest of its own way by itself. A box that is dragged or resized has it all at once.
import { useLayoutEffect, type RefObject } from 'react'
import { byTheClock, reducedMotion } from './motion.ts'
import { listen } from './perf.ts'
import { TAP_GLIDE } from './text.ts'

const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'
/** Its middle, as seen from the box, and its size. */
type Place = { x: number; y: number; w: number; h: number }

/** `things` in `box` go; those that are `grounds` too grow or shrink on the way, by their ground (their ::before). */
export function placesGlide(box: HTMLElement, things: string, grounds: string): () => void {
  let stood = new Map<HTMLElement, Place>()
  const runs = new Map<HTMLElement, Animation[]>()
  const off = (el: HTMLElement) => {
    if (!runs.has(el)) return [0, 0] as const
    const [x = 0, y = 0] = getComputedStyle(el).translate.split(' ').map(parseFloat)
    return [x || 0, y || 0] as const
  }
  /** How far it is drawn from its place now, with what it stands in. */
  const drawn = (el: HTMLElement) => {
    let x = 0, y = 0
    for (let at: HTMLElement | null = el; at && at !== box; at = at.parentElement) { const [ox, oy] = off(at); x += ox; y += oy }
    return [x, y] as const
  }
  const note = () => {
    const from = box.getBoundingClientRect(), now = new Map<HTMLElement, Place>()
    for (const el of box.querySelectorAll<HTMLElement>(things)) {
      const r = el.getBoundingClientRect(), [ox, oy] = drawn(el)
      if (r.width) now.set(el, { x: r.left + r.width / 2 - ox - from.left, y: r.top + r.height / 2 - oy - from.top, w: r.width, h: r.height })
    }
    stood = now
  }
  const run = (el: HTMLElement, frames: Keyframe[], of?: string) => {
    const a = el.animate(frames, { duration: TAP_GLIDE.ms, easing: EASE, pseudoElement: of ?? null })
    const mine = runs.get(el) ?? []
    mine.push(a)
    runs.set(el, mine)
    a.onfinish = a.oncancel = () => { if (runs.get(el) === mine && mine.every((m) => m.playState === 'finished')) runs.delete(el) }
  }
  const sizes = new ResizeObserver(note)
  const watch = () => { sizes.disconnect(); for (const el of [box, ...box.children, ...stood.keys()]) sizes.observe(el) }
  note()
  watch()
  const changes = new MutationObserver(() => {
    const was = stood, at = new Map<HTMLElement, readonly [number, number]>(), grown = new Map<HTMLElement, [number, number]>()
    byTheClock([...runs.values()].flat(), () => {
      for (const el of was.keys()) if (el.isConnected) {
        at.set(el, drawn(el))
        if (runs.has(el) && el.matches(grounds)) { const g = getComputedStyle(el, '::before'); grown.set(el, [parseFloat(g.left) || 0, parseFloat(g.top) || 0]) }
      }
    })
    for (const mine of runs.values()) for (const a of mine) { a.onfinish = a.oncancel = null; a.cancel() }
    runs.clear()
    note()
    watch()
    if (reducedMotion() || document.hidden) return
    const led = new Map<HTMLElement, readonly [number, number] | null>()
    for (const [el, now] of stood) {
      let up = el.parentElement
      while (up && up !== box && !led.has(up)) up = up.parentElement
      const by = up && up !== box ? led.get(up)! : [0, 0] as const, old = was.get(el)
      if (!old || !by) {
        led.set(el, null)
        if (by) run(el, [{ opacity: 0 }, {}])
        continue
      }
      const [ox, oy] = at.get(el) ?? [0, 0], x = old.x + ox - now.x, y = old.y + oy - now.y
      led.set(el, [x, y])
      if (Math.abs(x - by[0]) >= 0.5 || Math.abs(y - by[1]) >= 0.5) run(el, [{ translate: `${x - by[0]}px ${y - by[1]}px` }, { translate: '0px 0px' }])
      if (!el.matches(grounds)) continue
      const [gx, gy] = grown.get(el) ?? [0, 0], w = (now.w - old.w) / 2 + gx, h = (now.h - old.h) / 2 + gy
      if (Math.abs(w) >= 0.5 || Math.abs(h) >= 0.5) run(el, [{ inset: `${h}px ${w}px` }, { inset: '0px' }], '::before')
    }
  })
  // What is beside them in the box (a chat) comes and goes; what it holds is none of theirs.
  changes.observe(box, { childList: true })
  for (const el of box.children) if (el.querySelector(things)) changes.observe(el, { childList: true, subtree: true })
  const scrolls = (e: Event) => { for (const el of stood.keys()) if ((e.target as Node).contains(el)) return note() }
  const unbind = listen(box, 'scroll', scrolls, { capture: true, passive: true })
  // One that is still on its way stays under the finger that has come down on it.
  let held: Animation[] = []
  const hold = () => { held = [...runs.values()].flat().filter((a) => a.playState === 'running'); for (const a of held) a.pause() }
  const free = () => { const of = held; held = []; setTimeout(() => { for (const a of of) if (a.playState === 'paused') a.play() }) }
  box.addEventListener('pointerdown', hold, true)
  document.addEventListener('pointerup', free, true)
  document.addEventListener('pointercancel', free, true)
  return () => {
    changes.disconnect()
    sizes.disconnect()
    unbind()
    box.removeEventListener('pointerdown', hold, true)
    document.removeEventListener('pointerup', free, true)
    document.removeEventListener('pointercancel', free, true)
    for (const mine of runs.values()) for (const a of mine) a.cancel()
  }
}

export function usePlacesGlide(box: RefObject<HTMLElement | null>, things: string, grounds: string) {
  useLayoutEffect(() => (box.current ? placesGlide(box.current, things, grounds) : undefined), [box, things, grounds])
}
