// What stands on one line (Search's tabs, its tools) and makes room: a tab more or less, a word that gets longer, the strip
// that brings the chosen tab into view. The line has its new shape at once, so a press lands on what is there; what he sees
// goes sideways from where it stood to where it stands, by transform, in the time a new message glides in, and what is new
// comes up in its place. In one frame all of it leaped.
import { useLayoutEffect, type RefObject } from 'react'
import { listen } from './perf.ts'
import { byTheClock, reducedMotion } from './motion.ts'
import { TAP_GLIDE } from './text.ts'

const EASE = 'cubic-bezier(0.42, 0, 0.58, 1)'

/** Each `piece` of `line` stands by itself: none is in another. */
export function lineGlide(line: HTMLElement, piece: string): () => void {
  let stood = new Map<Element, number>()
  const runs = new Map<Element, Animation>()
  const places = () => {
    const from = line.getBoundingClientRect().left
    return new Map([...line.querySelectorAll<HTMLElement>(piece)].map((el) => [el, el.getBoundingClientRect().left - from]))
  }
  const note = () => { if (!runs.size) stood = places() }
  note()
  const run = (el: Element, frames: Keyframe[]) => {
    const a = el.animate(frames, { duration: TAP_GLIDE.ms, easing: EASE })
    runs.set(el, a)
    a.onfinish = a.oncancel = () => { if (runs.get(el) === a) runs.delete(el); note() }
  }
  const changes = new MutationObserver(() => {
    // One on its way goes on from where he sees it.
    const was = runs.size ? byTheClock([...runs.values()], places) : stood
    for (const a of runs.values()) { a.onfinish = a.oncancel = null; a.cancel() }
    runs.clear()
    stood = places()
    if (reducedMotion() || document.hidden || ![...stood.keys()].some((el) => was.has(el))) return
    const wide = line.clientWidth
    for (const [el, now] of stood) {
      const old = was.get(el)
      if (old === undefined) run(el, [{ opacity: 0 }, {}])
      else if (Math.abs(old - now) >= 1 && Math.min(old, now) < wide) run(el, [{ transform: `translateX(${old - now}px)` }, { transform: 'none' }])
    }
  })
  changes.observe(line, { childList: true, characterData: true, subtree: true, attributeFilter: ['aria-selected'] })
  // Moved by his finger, or by the window: it stands there.
  const sizes = new ResizeObserver(note)
  sizes.observe(line)
  const off = listen(line, 'scroll', note, { passive: true })
  return () => {
    changes.disconnect()
    sizes.disconnect()
    off()
    for (const a of runs.values()) { a.onfinish = a.oncancel = null; a.cancel() }
  }
}

export function useLineGlide(line: RefObject<HTMLElement | null>, piece: string) {
  useLayoutEffect(() => (line.current ? lineGlide(line.current, piece) : undefined), [])
}
