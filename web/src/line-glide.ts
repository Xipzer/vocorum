// What stands on one line (Search's tabs, its tools) and makes room: a tab more or less, a word that gets longer, the strip
// that brings the chosen tab into view. The line has its new shape at once, so a press lands on what is there; what he sees
// goes sideways from where it stood to where it stands, by transform, in the time a new message glides in, and what is new
// comes up in its place. In one frame all of it leaped.
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { listen } from './perf.ts'
import { byTheClock, reducedMotion } from './motion.ts'
import { TAP_GLIDE } from './text.ts'

const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'

/** Each `piece` of `line` stands by itself: none is in another. `glide`: for what no change of the page tells, a line the
 *  app itself has just scrolled. */
export function lineGlide(line: HTMLElement, piece: string): { glide: () => void; stop: () => void } {
  type Place = { left: number; right: number }
  let stood = new Map<Element, Place>()
  const runs = new Map<Element, Animation>()
  const places = () => {
    const from = line.getBoundingClientRect().left
    return new Map([...line.querySelectorAll<HTMLElement>(piece)].map((el) => { const at = el.getBoundingClientRect(); return [el, { left: at.left - from, right: at.right - from }] }))
  }
  const note = () => { if (!runs.size) stood = places() }
  note()
  const run = (el: Element, frames: Keyframe[]) => {
    const a = el.animate(frames, { duration: TAP_GLIDE.ms, easing: EASE })
    runs.set(el, a)
    a.onfinish = a.oncancel = () => { if (runs.get(el) === a) runs.delete(el); note() }
  }
  const glide = () => {
    changes.takeRecords()
    // One on its way goes on from where he sees it.
    const was = runs.size ? byTheClock([...runs.values()], places) : stood
    for (const a of runs.values()) { a.onfinish = a.oncancel = null; a.cancel() }
    runs.clear()
    stood = places()
    if (reducedMotion() || document.hidden || ![...stood.keys()].some((el) => was.has(el))) return
    const wide = line.clientWidth
    for (const [el, now] of stood) {
      const old = was.get(el)
      // One that starts out of sight, before the line, is seen by its end: longer or shorter now too, it goes with that, or
      // it would lie over what is beside it. One whose start he saw goes from there, and what is new of it is
      // uncovered on the way.
      const seen = old && old.left >= -1
      const by = old && (!seen && Math.min(old.left, now.left) < -1 ? old.right - now.right : old.left - now.left)
      const more = seen && now.left < -1 ? Math.max(0, now.right - now.left - (old.right - old.left)) : 0
      if (!old || by === undefined) run(el, [{ opacity: 0 }, {}])
      else if (Math.abs(by) >= 1 && Math.min(old.left, now.left) < wide) run(el, more
        ? [{ transform: `translateX(${by}px)`, clipPath: `inset(0 ${more}px 0 0)` }, { transform: 'none', clipPath: 'inset(0)' }]
        : [{ transform: `translateX(${by}px)` }, { transform: 'none' }])
    }
  }
  const changes = new MutationObserver(glide)
  changes.observe(line, { childList: true, characterData: true, subtree: true, attributeFilter: ['aria-selected'] })
  // Moved by his finger, or by the window: it stands there.
  const sizes = new ResizeObserver(note)
  sizes.observe(line)
  const off = listen(line, 'scroll', note, { passive: true })
  const stop = () => {
    changes.disconnect()
    sizes.disconnect()
    off()
    for (const a of runs.values()) { a.onfinish = a.oncancel = null; a.cancel() }
  }
  return { glide, stop }
}

export function useLineGlide(line: RefObject<HTMLElement | null>, piece: string) {
  const glides = useRef<ReturnType<typeof lineGlide> | undefined>(undefined)
  useLayoutEffect(() => {
    if (!line.current) return
    const one = (glides.current = lineGlide(line.current, piece))
    return () => { glides.current = undefined; one.stop() }
  }, [])
  return glides
}
